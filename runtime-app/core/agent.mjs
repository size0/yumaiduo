// Provider- and business-independent agent runtime. No HTTP, credentials or ticket rules.
export class AgentError extends Error {
  constructor(code,message){super(message);this.name='AgentError';this.code=code;}
}
export function waitForAgent(promise,signal){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}
const coreFail=(code,message)=>new AgentError(code,message);
const coreOwn=(o,k)=>Object.hasOwn(o,k);
const coreObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const coreSchemaKeys=new Set(['type','description','properties','required','additionalProperties','items','enum','minimum','maximum','minLength','maxLength','minItems','maxItems']);
const toolCauses=new Set(['CONVERSATION_ORDER_CHANGED','HUMAN_TAKEOVER','ORDER_CONTEXT_SOURCE_REQUIRED','ORDER_CONTEXT_IDENTITY_UNVERIFIED','ORDER_IDENTITY_UNVERIFIED','ORDER_NOT_UNPAID','PROBE_CLEANUP_PENDING','PROBE_CONTEXT_UNVERIFIED']);
function coreCheckSchema(s,depth=0){
  if(depth>12||!coreObject(s)||Object.keys(s).some(k=>!coreSchemaKeys.has(k))||!['object','array','string','number','integer','boolean','null'].includes(s.type))throw coreFail('INVALID_SCHEMA','工具使用了不支持的参数 schema');
  if(s.enum&&(!Array.isArray(s.enum)||!s.enum.length))throw coreFail('INVALID_SCHEMA','工具 enum 无效');
  for(const k of ['minimum','maximum','minLength','maxLength','minItems','maxItems'])if(s[k]!=null&&(!Number.isFinite(s[k])||!['minimum','maximum'].includes(k)&&(!Number.isInteger(s[k])||s[k]<0)))throw coreFail('INVALID_SCHEMA','工具参数范围无效');
  if(s.type==='object'){
    if(s.properties!=null&&!coreObject(s.properties)||s.additionalProperties!=null&&typeof s.additionalProperties!=='boolean'||s.required!=null&&(!Array.isArray(s.required)||s.required.some(k=>typeof k!=='string'||!coreOwn(s.properties||{},k))))throw coreFail('INVALID_SCHEMA','工具对象 schema 无效');
    for(const child of Object.values(s.properties||{}))coreCheckSchema(child,depth+1);
  }
  if(s.type==='array'){if(!s.items)throw coreFail('INVALID_SCHEMA','数组工具参数需要 items');coreCheckSchema(s.items,depth+1);}
}
function coreValid(v,s,depth=0){
  if(depth>12)return false;
  const type=s.type;
  if(type==='object'&&!coreObject(v)||type==='array'&&!Array.isArray(v)||type==='null'&&v!==null||type==='integer'&&!Number.isSafeInteger(v)||type==='number'&&!Number.isFinite(v)||['string','boolean'].includes(type)&&typeof v!==type)return false;
  if(s.enum&&!s.enum.some(item=>JSON.stringify(item)===JSON.stringify(v)))return false;
  if(type==='object')return !(s.required||[]).some(k=>!coreOwn(v,k))&&Object.keys(v).every(k=>coreOwn(s.properties||{},k)?coreValid(v[k],s.properties[k],depth+1):s.additionalProperties!==false);
  if(type==='array')return v.length>=(s.minItems??0)&&v.length<=(s.maxItems??1000)&&v.every(item=>coreValid(item,s.items,depth+1));
  if(type==='string')return v.length>=(s.minLength??0)&&v.length<=(s.maxLength??10000);
  if(type==='integer'||type==='number')return v>=(s.minimum??-Infinity)&&v<=(s.maximum??Infinity);
  return true;
}
export function createToolRegistry(plugins=[]){
  const entries=new Map();
  for(const plugin of plugins){
    if(!Array.isArray(plugin?.tools))throw coreFail('INVALID_PLUGIN','插件必须提供 tools 数组');
    for(const item of plugin.tools){
      const d=item?.definition,f=d?.function;
      if(d?.type!=='function'||!/^[-\w]{1,64}$/.test(f?.name||'')||entries.has(f.name)||typeof item.execute!=='function'||f.parameters?.type!=='object')throw coreFail('INVALID_TOOL','工具定义无效或名称重复');
      coreCheckSchema(f.parameters);
      entries.set(f.name,{definition:structuredClone(d),execute:item.execute});
    }
  }
  return Object.freeze({
    definitions:()=>[...entries.values()].map(e=>structuredClone(e.definition)),
    async execute(call,context){
      const entry=entries.get(call.function.name);
      if(!entry)return {executed:false,args:null,result:{error:'不允许调用未注册工具',code:'TOOL_NOT_ALLOWED'}};
      let args;
      try{args=JSON.parse(call.function.arguments);}catch{return {executed:false,args:null,result:{error:'工具参数不是有效JSON',code:'INVALID_ARGUMENTS'}};}
      if(!coreValid(args,entry.definition.function.parameters))return {executed:false,args:null,result:{error:'工具参数不符合定义',code:'INVALID_ARGUMENTS'}};
      let result;
      try{result=await waitForAgent(Promise.resolve().then(()=>entry.execute(structuredClone(args),context)),context.signal);}
      catch(error){if(context.signal.aborted)throw context.signal.reason;const cause=error?.code||error?.message;const diagnostic={tool:call.function.name,...(toolCauses.has(cause)?{cause_code:cause}:{})};// 工具抛错不再让整轮回复失败（那会把买家回复打成“暂未查到结果”这类兜底话术）；
// 把错误作为工具结果交回模型，由模型改用其它工具或向买家说明。
if(typeof context.onToolFailure==='function'){try{context.onToolFailure(diagnostic);}catch{}}const code=typeof cause==='string'&&/^[A-Z][A-Z0-9_]{1,63}$/.test(cause)?cause:'TOOL_ERROR';return {executed:true,args,result:{status:'error',code,summary:'这次没有取到结果，未自动重试；不要重复提交同一写操作，可换只读工具或向买家说明正在核实。',diagnostic}};}
      let encoded;
      try{encoded=JSON.stringify(result);}catch{throw coreFail('INVALID_TOOL_RESULT','工具返回值不是有效JSON');}
      if(encoded===undefined||encoded.length>262144)throw coreFail('INVALID_TOOL_RESULT','工具返回值为空或超过大小限制');
      return {executed:true,args,result:JSON.parse(encoded)};
    },
  });
}
export function agentUsage(value={}){
  return Object.fromEntries(['prompt_tokens','completion_tokens','total_tokens'].map(k=>[k,Number.isSafeInteger(value[k])&&value[k]>=0?value[k]:0]));
}
function coreValidateCompletion(message,maxToolCalls){
  const calls=message?.tool_calls||[];
  if(message?.role!=='assistant'||message.content!=null&&typeof message.content!=='string'||!Array.isArray(calls)||calls.length>maxToolCalls||!calls.length&&!message.content)throw coreFail('INVALID_COMPLETION','模型未返回有效正文或工具调用');
  const ids=new Set();
  for(const c of calls){
    if(c?.type!=='function'||typeof c.id!=='string'||!c.id||c.id.length>200||ids.has(c.id)||!/^[-\w]{1,64}$/.test(c.function?.name||'')||typeof c.function?.arguments!=='string'||c.function.arguments.length>10000)throw coreFail('INVALID_COMPLETION','模型工具调用结构无效');
    ids.add(c.id);
  }
  return calls;
}
export async function runAgent({provider,messages,tools=createToolRegistry(),signal:externalSignal,timeoutMs=180000,toolTimeoutMs=30000,toolTimeoutFor,maxRounds=5,maxToolCalls=8,onEvent=()=>{},completeAfterTools}){
  if(toolTimeoutFor!==undefined&&typeof toolTimeoutFor!=='function')throw coreFail('INVALID_CONFIG','工具超时设置无效');
  if(typeof provider?.stream!=='function'||!Array.isArray(messages)||!messages.length||!Number.isInteger(maxRounds)||maxRounds<1||maxRounds>50||!Number.isInteger(maxToolCalls)||maxToolCalls<1||maxToolCalls>32||![timeoutMs,toolTimeoutMs].every(n=>Number.isInteger(n)&&n>0&&n<=3600000))throw coreFail('INVALID_CONFIG','Agent运行配置无效');
  const history=structuredClone(messages),runId=crypto.randomUUID(),started=Date.now(),abort=new AbortController();
  const timer=setTimeout(()=>abort.abort(coreFail('TIMEOUT','Agent请求超时，未自动重试')),timeoutMs);
  const stop=()=>abort.abort(coreFail('ABORTED','Agent请求已停止'));
  externalSignal?.addEventListener('abort',stop,{once:true});if(externalSignal?.aborted)stop();
  const signal=abort.signal,trace=[],usage=agentUsage();let modelCalls=0,toolCalls=0;
  const stats=()=>({run_id:runId,model_calls:modelCalls,tool_calls:toolCalls,usage:{...usage},elapsed_ms:Date.now()-started,trace:structuredClone(trace)});
  const emit=async(event)=>{
    signal.throwIfAborted();
    const e={...event,run_id:runId,elapsed_ms:Date.now()-started};
    // Default trace contains metadata only; live tool payloads are available to the caller.
    if(e.type!=='delta')trace.push({type:e.type,round:e.round,name:e.name,executed:e.executed,elapsed_ms:e.elapsed_ms});
    await waitForAgent(Promise.resolve().then(()=>onEvent(structuredClone(e))),signal);
  };
  try{
    await emit({type:'run_start'});
    for(let round=1;round<=maxRounds;round++){
      modelCalls++;await emit({type:'model_start',round});
      const iterator=provider.stream({messages:structuredClone(history),tools:tools.definitions(),signal})[Symbol.asyncIterator]();
      let completion=null;
      try{
        while(true){
          const {done,value}=await waitForAgent(iterator.next(),signal);if(done)break;
          if(value?.type==='delta'){if(completion)throw coreFail('INVALID_COMPLETION','结束后收到额外模型内容');await emit({...value,round});}
          else if(value?.type==='completion'&&!completion)completion=value;
          else throw coreFail('INVALID_COMPLETION','模型适配器事件无效');
        }
      }finally{Promise.resolve(iterator.return?.()).catch(()=>{});}
      const calls=coreValidateCompletion(completion?.message,maxToolCalls);
      const used=agentUsage(completion.usage);for(const key of Object.keys(usage))usage[key]+=used[key];
      await emit({type:'model_end',round,selected_tools:calls.map(c=>c.function.name),usage:used});
      history.push(structuredClone(completion.message));
      if(!calls.length){
        await emit({type:'run_end',...stats()});signal.throwIfAborted();
        return {status:'completed',message:structuredClone(completion.message),messages:history,...stats()};
      }
      if(round===maxRounds)throw coreFail('ROUND_LIMIT','工具查询轮数达到上限，回答未完成');
      if(toolCalls+calls.length>maxToolCalls)throw coreFail('TOOL_LIMIT','工具调用总数达到上限，本批未执行');
      const completedTools=[];
      for(const call of calls){
        signal.throwIfAborted();toolCalls++;await emit({type:'tool_start',round,name:call.function.name});
        const budget=toolTimeoutFor?toolTimeoutFor(call.function.name):toolTimeoutMs;
        if(!Number.isInteger(budget)||budget<=0||budget>3600000)throw coreFail('INVALID_CONFIG','工具超时设置无效');
        const toolAbort=new AbortController();const toolTimer=setTimeout(()=>toolAbort.abort(coreFail('TOOL_TIMEOUT','工具执行超时，状态需核实，未自动重试')),budget);
        let value;
        try{const toolSignal=AbortSignal.any([signal,toolAbort.signal]);value=await waitForAgent(tools.execute(call,{signal:toolSignal,runId,round}),toolSignal);}
        finally{clearTimeout(toolTimer);}
        await emit({type:'tool_end',round,name:call.function.name,arguments:value.args,result:value.result,executed:value.executed});
        history.push({role:'tool',tool_call_id:call.id,content:JSON.stringify(value.result)});
        completedTools.push({name:call.function.name,...value});
      }
      if(completeAfterTools){
        signal.throwIfAborted();const content=completeAfterTools(structuredClone(completedTools));
        if(content!=null){
          if(typeof content!=='string'||!content)throw coreFail('INVALID_COMPLETION','工具完成回复无效');
          const message={role:'assistant',content};history.push(message);await emit({type:'run_end',...stats()});signal.throwIfAborted();
          return {status:'completed',message,messages:history,...stats()};
        }
      }
    }
  }catch(error){
    const failure=signal.aborted?signal.reason:error instanceof AgentError?error:coreFail('AGENT_FAILED','Agent运行失败，未自动重试');
    failure.stats=stats();
    // Report terminal status even after abort, but do not let logging block termination.
    try{Promise.resolve(onEvent({type:'run_error',run_id:runId,code:failure.code,...failure.stats})).catch(()=>{});}catch{}
    throw failure;
  }finally{clearTimeout(timer);externalSignal?.removeEventListener('abort',stop);abort.abort();}
}

export class AgentSession {
  #history;#options;#busy=false;#system;
  constructor({system='',...options}){
    if(typeof system!=='string')throw coreFail('INVALID_CONFIG','系统提示词必须为字符串');
    this.#system=system;this.#options={...options};this.clear();
  }
  get messages(){return structuredClone(this.#history);}
  clear(){if(this.#busy)throw coreFail('SESSION_BUSY','会话正在运行');this.#history=this.#system?[{role:'system',content:this.#system}]:[];}
  async send(content,{signal,onEvent}={}){
    if(this.#busy)throw coreFail('SESSION_BUSY','同一会话不能同时发送两轮消息');
    if(typeof content!=='string'&&!Array.isArray(content)||!content.length)throw coreFail('INVALID_MESSAGE','用户消息不能为空');
    this.#busy=true;
    try{
      const result=await runAgent({...this.#options,signal,onEvent:onEvent??this.#options.onEvent,messages:[...this.messages,{role:'user',content:structuredClone(content)}]});
      // Persist only completed user/assistant pairs; internal tool traces remain run-scoped.
      this.#history.push({role:'user',content:structuredClone(content)},{role:'assistant',content:result.message.content});
      return result;
    }finally{this.#busy=false;}
  }
}
