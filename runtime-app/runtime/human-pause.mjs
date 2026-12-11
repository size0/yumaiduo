import {ownRepriceStateNotice} from './own-reprice-notice.mjs';
import {manualTermsCommand} from './human-terms-boundary.mjs';
import {quotePauseHistory} from './quote-pause-history.mjs';
// Only conversation replies wait. Payment, procurement and ticket delivery do
// not acquire new transaction authority from a chat-history observation.
import {receptionAllowed} from './operator-policy.mjs';
export function createHumanPause({store,business}){
 // 付款风控提示（口径与店铺既有文案一致）不受人工暂停限制：
 // 这类话说晚了买家会直接付错金额。
 const paymentSafety=c=>/先不要付款|不要付款|不要重复付款/u.test(String(c?.text||''));
 const eligible=c=>paymentSafety(c)||(['text','image'].includes(c.type)&&(!c.notice_kind||['greeting','offshelf'].includes(c.notice_kind)));
 async function check(input){
  const row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(input.id);
  if(!row||row.status!=='running')return {allowed:false};
  const command=JSON.parse(row.body);
  if(!eligible({...command,type:row.type})||command.identity.platform!=='xianyu')return {allowed:true,wait_seconds:0};
  const cfg=await business(command.identity,'config',{}),seconds=cfg.reception?.human_pause_seconds??0;
  if(!receptionAllowed(command.identity,cfg)||store.session(row.scope)?.human||store.db.prepare('SELECT status FROM commands WHERE id=?').get(row.id)?.status!=='running')return {allowed:false};
  if(!Number.isInteger(seconds)||seconds<0||seconds>300)return {allowed:false};
  if(seconds===0)return {allowed:true,wait_seconds:0};
  const shared=quotePauseHistory(input.pause_history,command.identity,seconds);
  if(shared)input={...input,...shared};
  if(!Object.hasOwn(input,'observations')&&!input.unavailable)return {allowed:true,wait_seconds:seconds};
  const now=Date.now(),items=input.observations;
  const valid=!input.unavailable&&input.complete===true&&Array.isArray(items)&&items.length<=100&&items.every(m=>
   m&&typeof m.messageId==='string'&&m.messageId.length>0&&m.messageId.length<=200&&['inbound','outbound'].includes(m.direction)
   &&m.accountUnb===command.identity.shop_id&&m.chatId===command.identity.chat_id&&m.peerUnb===command.identity.buyer_id
   &&Number.isSafeInteger(m.sentAtMs)&&m.sentAtMs>=0&&m.sentAtMs<=now+5000);
  let until=valid?0:now+5000;
  if(valid){
   const own=new Set(store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded' AND receipt IS NOT NULL").all(row.scope).map(r=>r.id).filter(Boolean));
   const live=store.session(row.scope)?.state;
   const native=m=>{const observed=live?.conversation_observation?.messages?.find(x=>x.message_id===m.messageId&&Date.parse(x.sent_at)===m.sentAtMs);return ownRepriceStateNotice(live,command.identity,observed,now);};
   for(const message of items)if(message.direction==='outbound'&&!own.has(message.messageId)&&!native(message))until=Math.max(until,message.sentAtMs+seconds*1000);
   const latest=items.filter(m=>m.direction==='outbound'&&!own.has(m.messageId)&&!native(m)&&m.sentAtMs>=row.created).sort((a,b)=>b.sentAtMs-a.sentAtMs)[0],session=store.session(row.scope);
   if(latest&&session?.state?.task_id===command.task_id&&manualTermsCommand(command,row.type,{state:session?.state,identity:command.identity})){const s=session.state,prior=s.manual_reply_cutoff;if(!prior||prior.task_id!==s.task_id||prior.at<latest.sentAtMs){s.manual_reply_cutoff={task_id:s.task_id,scope:JSON.stringify([command.identity.platform,command.identity.tenant_id,command.identity.shop_id,command.identity.buyer_id,command.identity.chat_id]),at:latest.sentAtMs,message_id:latest.messageId,transactions_authorized:false};store.save(row.scope,s);}store.trace(row.scope,row.event_id,{type:'manual_reply_superseded_quote',command_id:row.id});return {allowed:false,code:'MANUAL_REPLY_SUPERSEDED'};}
  }
  const current=store.db.prepare('SELECT * FROM commands WHERE id=? AND status=\'running\'').get(row.id);
  if(!current||store.session(row.scope)?.human)return {allowed:false};
  if(until<=now)return {allowed:true,wait_seconds:seconds,...(shared?{history_checked:true}:{})};
  const saved=JSON.parse(current.body),base=saved.human_pause_base_not_before??saved.not_before??0;
  saved.human_pause_base_not_before=base;saved.human_pause_until=until;saved.not_before=Math.max(base,until);
  store.db.prepare("UPDATE commands SET status='pending',body=? WHERE id=? AND status='running'").run(JSON.stringify(saved),row.id);
  store.trace(row.scope,row.event_id,{type:'human_reply_deferred',until,history_verified:valid});
  return {allowed:false,deferred:true,until};
 }
 function reset(identity){
  for(const row of store.db.prepare("SELECT id,body FROM commands WHERE status='pending' AND json_type(body,'$.human_pause_until') IS NOT NULL").all()){
   const body=JSON.parse(row.body);
   if(['platform','tenant_id','shop_id'].some(key=>body.identity?.[key]!==identity[key]))continue;
   body.not_before=body.human_pause_base_not_before??0;delete body.human_pause_base_not_before;delete body.human_pause_until;
   store.db.prepare("UPDATE commands SET body=? WHERE id=? AND status='pending'").run(JSON.stringify(body),row.id);
  }
 }
 return {check,reset};
}
