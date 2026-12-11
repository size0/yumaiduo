// One turn's raw read only. Applying recognition remains the Agent tool's job.
import {agentInquiry} from './agent-inquiry.mjs';

export function prepareRecognitionRead({identity,state,message,read,onEvent=()=>{}}){
  if(!['xianyu','pinduoduo','taobao'].includes(identity?.platform)||!agentInquiry(state)||
     !message?.image_url||message.kind||message.origin||message.order_id||
     state.extractions?.some(e=>e.message_id===message.id&&e.kind==='liangpiao'))return null;
  const url=message.image_url,city=state.request?.city_name,abort=new AbortController(),started=Date.now();
  let consumed=false,settled=false;
  const pending=Promise.resolve().then(()=>{abort.signal.throwIfAborted();return read(url,city,abort.signal);}).then(
    value=>({ok:true,value}),error=>({ok:false,error})
  ).then(result=>{settled=true;try{onEvent({type:'recognition_read_ahead',status:result.ok?'ready':'unavailable',duration_ms:Date.now()-started,consumed});}catch{}return result;});
  const close=async()=>{if(!settled)abort.abort(Error('UNUSED_RECOGNITION_READ'));await pending;};
  return {
    async read(nextUrl,nextCity,signal){
      signal?.throwIfAborted();
      if(nextUrl!==url||!Object.is(nextCity,city)){await close();signal?.throwIfAborted();return read(nextUrl,nextCity,signal);}
      consumed=true;const cancel=()=>abort.abort(signal.reason);
      signal?.addEventListener('abort',cancel,{once:true});
      try{const result=await pending;signal?.throwIfAborted();if(!result.ok)throw result.error;return result.value;}
      finally{signal?.removeEventListener('abort',cancel);}
    },
    close
  };
}
