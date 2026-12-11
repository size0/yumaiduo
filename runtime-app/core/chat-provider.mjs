import {AgentError,agentUsage,waitForAgent} from './agent.mjs';

// OpenAI-compatible Chat Completions transport; the endpoint/key are server-owned.
export function createChatProvider({apiKey,model,endpoint='https://api.deepseek.com/chat/completions',temperature=0.3,maxTokens=2048,thinking,fetcher=fetch,retryWait=ms=>new Promise(r=>setTimeout(r,ms)),onTiming=()=>{}}){
  if(typeof apiKey!=='string'||!apiKey||typeof model!=='string'||!model)throw new AgentError('INVALID_CONFIG','模型或服务端密钥未配置');
  const url=new URL(endpoint);
  const localHttp=url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if(url.protocol!=='https:'&&!localHttp||url.username||url.password)throw new AgentError('INVALID_CONFIG','模型服务需要HTTPS或本机HTTP，凭据请使用apiKey');
  return Object.freeze({
    async *stream({messages,tools=[],signal}){
      const t0=Date.now();let requestMs=null,firstMs=null,httpStatus=null;
      const payload={model,messages,temperature,max_tokens:maxTokens,stream:true,stream_options:{include_usage:true}};
      if(tools.length)payload.tools=tools;
      if(thinking!==undefined)payload.thinking={type:thinking?'enabled':'disabled'};
      if(model==='gpt-6-luna'&&url.origin==='https://airelvo.cc'&&url.pathname==='/v1/chat/completions'){
        payload.reasoning_effort='none';
      }
      let response;
      for(let attempt=0;attempt<3;attempt++){
        const tFetch=Date.now();
        try{response=await waitForAgent(fetcher(url.href,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${apiKey}`},body:JSON.stringify(payload),signal}),signal);requestMs=Date.now()-tFetch;httpStatus=response.status;}
        catch(error){if(signal.aborted)throw signal.reason;if(attempt<2){await waitForAgent(retryWait(250*(attempt+1)),signal);continue;}throw new AgentError('MODEL_CONNECTION','无法连接模型服务');}
        if(response.ok)break;
        const status=response.status;await response.body?.cancel();
        if((status===429||status>=500)&&attempt<2){await waitForAgent(retryWait(250*(attempt+1)),signal);continue;}
        const code=status===402?'MODEL_BALANCE':[401,403].includes(status)?'MODEL_AUTH':status===429?'MODEL_RATE_LIMIT':'MODEL_HTTP';
        const error=new AgentError(code,`模型请求失败（HTTP ${status}）`);error.diagnostic={http_status:status,stage:'request'};throw error;
      }
      if(!response.body)throw new AgentError('MODEL_STREAM','模型未返回数据流');
      const reader=response.body.getReader(),decoder=new TextDecoder();
      let buffer='',content='',reasoning='',finish=null,ended=false,usage=agentUsage(),totalSize=0;
      const calls=[];
      const cancel=()=>{reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});
      function parse(block){
        const data=block.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n').trim();
        if(!data)return null;
        if(ended)throw new AgentError('MODEL_STREAM','模型流结束后收到额外数据');
        if(data==='[DONE]'){ended=true;return null;}
        let chunk;try{chunk=JSON.parse(data);}catch{throw new AgentError('MODEL_STREAM','模型数据格式异常');}
        if(!chunk||chunk.error)throw new AgentError('MODEL_STREAM','模型流返回错误');
        if(chunk.usage)usage=agentUsage(chunk.usage);
        if(chunk.choices!=null&&(!Array.isArray(chunk.choices)||chunk.choices.length>1))throw new AgentError('MODEL_STREAM','模型返回了不支持的候选数量');
        const choice=chunk.choices?.[0],delta=choice?.delta||{};
        if(delta.content!=null&&typeof delta.content!=='string'||delta.reasoning_content!=null&&typeof delta.reasoning_content!=='string'||delta.tool_calls!=null&&!Array.isArray(delta.tool_calls))throw new AgentError('MODEL_STREAM','模型增量结构无效');
        if(finish&&(delta.content||delta.reasoning_content||delta.tool_calls?.length))throw new AgentError('MODEL_STREAM','终止后收到额外模型内容');
        if(choice?.finish_reason)finish=choice.finish_reason;
        content+=delta.content||'';reasoning+=delta.reasoning_content||'';
        for(const c of delta.tool_calls||[]){
          const i=c.index;
          if(!Number.isInteger(i)||i<0||i>7||c.type!=null&&c.type!=='function'||c.function?.name!=null&&typeof c.function.name!=='string'||c.function?.arguments!=null&&typeof c.function.arguments!=='string'||c.id!=null&&typeof c.id!=='string')throw new AgentError('MODEL_STREAM','模型工具增量无效');
          calls[i]||={id:'',type:'function',function:{name:'',arguments:''}};
          const item=calls[i];if(c.id)item.id=c.id;item.function.name+=c.function?.name||'';item.function.arguments+=c.function?.arguments||'';
          if(item.function.arguments.length>10000||item.function.name.length>64)throw new AgentError('MODEL_STREAM','工具参数超长');
        }
        return delta.content||delta.reasoning_content?{type:'delta',content:delta.content||'',reasoning:delta.reasoning_content||''}:null;
      }
      try{
        while(true){
          const part=await waitForAgent(reader.read(),signal);if(firstMs===null)firstMs=Date.now()-t0;totalSize+=part.value?.byteLength||0;
          if(totalSize>2097152)throw new AgentError('MODEL_STREAM','模型响应超过大小限制');
          buffer+=decoder.decode(part.value||new Uint8Array(),{stream:!part.done});
          // Normalize only complete CRLF pairs; a CR split across reads stays buffered.
          buffer=buffer.replace(/\r\n/g,'\n');let index;
          while((index=buffer.indexOf('\n\n'))>=0){const event=parse(buffer.slice(0,index));buffer=buffer.slice(index+2);if(event)yield event;}
          if(ended){if(buffer.trim())throw new AgentError('MODEL_STREAM','模型流结束后收到额外数据');break;}
          if(part.done){if(buffer.trim()){const event=parse(buffer);if(event)yield event;}break;}
        }
        if(!ended)throw new AgentError('MODEL_STREAM','模型连接中断，回答未完成');
        if(finish==='length')throw new AgentError('MODEL_TRUNCATED','达到输出上限，回答未完成');
        if(!['stop','tool_calls'].includes(finish)||finish==='tool_calls'&&!calls.length||finish==='stop'&&calls.length||calls.filter(Boolean).length!==calls.length)throw new AgentError('MODEL_FINISH','模型结束状态无效');
        yield {type:'completion',message:{role:'assistant',content:content||null,...(reasoning?{reasoning_content:reasoning}:{}),...(calls.length?{tool_calls:calls}:{})},usage};
      }finally{try{onTiming({request_ms:requestMs,first_byte_ms:firstMs,total_ms:Date.now()-t0,http_status:httpStatus,...(response&&response.__modelTiming||{})});}catch{}signal.removeEventListener('abort',cancel);await reader.cancel().catch(()=>{});reader.releaseLock();}
    },
  });
}
