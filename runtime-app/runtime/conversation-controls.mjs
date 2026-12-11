// Conversation controls never erase durable request, quote or order facts.
export function memoryHistory(state,config={},now=Date.now()){
 const hours=Number.isInteger(config.hours)&&config.hours>=1&&config.hours<=24?config.hours:24;
 const limit=Number.isInteger(config.messages)&&config.messages>=5&&config.messages<=100?config.messages:50;
 const fallback=Number.isFinite(Date.parse(state.updated_at))?state.updated_at:new Date(now).toISOString();
 const history=(state.task_history||[]).filter(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string')
  .map(m=>({role:m.role,content:m.content,at:m.at||fallback}))
  .filter(m=>Number.isFinite(Date.parse(m.at))&&Date.parse(m.at)>=now-hours*3600000&&Date.parse(m.at)<=now).slice(-limit);
 while(history[0]?.role==='assistant')history.shift();
 return history;
}
export function consultationAllowed(order,config={}){
 if(config.enabled!==true)return true;
 const maximum=Number.isInteger(config.max_stage)&&config.max_stage>=0&&config.max_stage<=3?config.max_stage:2;
 // Only platform-verified facts classify a transaction, never buyer wording.
 const stage=order?.buyer_verified===true?(order.status===1?1:order.status===2?2:3):0;
 return stage<=maximum;
}
