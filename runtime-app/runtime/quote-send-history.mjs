import {annotateOwnRepriceState,ownRepriceStateNotice} from './own-reprice-notice.mjs';
import {scopeKey} from './store.mjs';
import {observeConversation} from './conversation-observation.mjs';
import {humanTermsBoundary,manualTermsCommand,manualReplySuperseded} from './human-terms-boundary.mjs';

// A read-only sender check. It never adopts a seller's price or changes orders.
export function createQuoteSendHistory({store,read,now=Date.now}) {
  const reads=new Map(),reuseMs=2000;
  async function history(scope,identity,sourceCreated) {
    const previous=reads.get(scope);
    if(previous&&previous.started>=sourceCreated&&(previous.pending||now()-previous.at<reuseMs))return previous.work;
    if(reads.size>=128)for(const [key,value] of reads)if(!value.pending){reads.delete(key);break;}
    // Do not grow an unbounded cache while all other scopes are in flight.
    const entry={pending:true,at:0,started:now()};
    entry.work=Promise.resolve().then(()=>read(identity)).then(rows=>{
      if(!Array.isArray(rows)||rows.length>100)throw Error('QUOTE_SEND_HISTORY_INCOMPLETE');
      entry.pending=false;entry.at=now();return {rows,observed_at:entry.at};
    }).catch(error=>{if(reads.get(scope)===entry)reads.delete(scope);throw error;});
    if(reads.size<128||reads.has(scope))reads.set(scope,entry);
    return entry.work;
  }
  async function check(id,{includePauseHistory=false}={}) {
    const row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(id);
    if(!row||row.status!=='running')return {allowed:false};
    const command=JSON.parse(row.body),session=store.session(row.scope),state=session?.state;
    if(command.identity?.platform!=='xianyu'||!['text','image','goods_card'].includes(row.type)
      ||command.notice_kind||command.checkout_guide||!manualTermsCommand(command,row.type,{state,identity:command.identity}))return {allowed:true};
    if(scopeKey(command.identity)!==row.scope||session.human||!state?.task_id||command.task_id!==state.task_id)return {allowed:false,code:'QUOTE_SEND_CONTEXT_CHANGED'};
    const task=state.task_id,version=state.requirement_version;
    const source=store.db.prepare('SELECT created FROM events WHERE id=? AND scope=?').get(row.event_id,row.scope);
    if(!source)return {allowed:false,code:'QUOTE_SEND_SOURCE_MISSING'};
    const nativeAtEntry=annotateOwnRepriceState(store,row.scope,command.identity,state,now());
    if(nativeAtEntry.changed)store.save(row.scope,state);
    const existing=humanTermsBoundary(state,command.identity);
    if(existing){if(state.manual_terms_boundary?.message_id!==existing.message_id){state.manual_terms_boundary=existing;store.save(row.scope,state);}return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};}
    if(manualReplySuperseded(state,command.identity,command,row.type,source.created))return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
    let rows,snapshot;
    try{snapshot=await history(row.scope,command.identity,source.created);rows=snapshot.rows;}catch{
      // No lasting hold or retry loop: this unsent command fails explicitly;
      // a later authorized inquiry can read again, without replaying this one.
      return {allowed:false,code:'QUOTE_SEND_HISTORY_UNAVAILABLE'};
    }
    const current=store.db.prepare('SELECT * FROM commands WHERE id=?').get(id),latest=store.session(row.scope);
    if(current?.status!=='running'||current.body!==row.body||current.scope!==row.scope||current.type!==row.type||current.event_id!==row.event_id||current.created!==row.created||latest?.human||latest?.state?.task_id!==task||latest.state.requirement_version!==version)return {allowed:false,code:'QUOTE_SEND_CONTEXT_CHANGED'};
    const ownIds=store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded' AND receipt IS NOT NULL").all(row.scope).map(r=>r.id).filter(Boolean);
    let observation;
    try{observation=observeConversation(rows,{identity:command.identity,taskId:task,since:now()-86400000,now:now(),ownIds,limit:100});}catch{return {allowed:false,code:'QUOTE_SEND_HISTORY_UNVERIFIED'};}
    // A full page is sufficient only when it spans the current source.
    // Otherwise an omitted newer seller message cannot be ruled out.
    if(rows.length===100&&!rows.some(r=>r.sentAtMs<=source.created))return {allowed:false,code:'QUOTE_SEND_HISTORY_UNAVAILABLE'};
    const proofState={...latest.state,conversation_observation:observation},native=annotateOwnRepriceState(store,row.scope,command.identity,proofState,now());
    if(native.changed){latest.state=proofState;store.save(row.scope,latest.state);}
    const boundary=humanTermsBoundary(proofState,command.identity,now());
    const human=observation.messages.findLast(m=>m.sender==='human_or_other'&&!ownRepriceStateNotice(proofState,command.identity,m,now())&&m.direction==='outbound'&&Date.parse(m.sent_at)>=source.created);
    if(boundary||human){
      if(boundary)latest.state.manual_terms_boundary=boundary;
      if(human){
        const at=Date.parse(human.sent_at),prior=latest.state.manual_reply_cutoff;
        if(!prior||prior.task_id!==task||prior.at<at)latest.state.manual_reply_cutoff={task_id:task,scope:JSON.stringify([command.identity.platform,command.identity.tenant_id,command.identity.shop_id,command.identity.buyer_id,command.identity.chat_id]),at,message_id:human.message_id,transactions_authorized:false};
      }
      store.save(row.scope,latest.state);
      store.trace(row.scope,row.event_id,{type:'quote_send_human_priority',command_id:id,message_id:boundary?.message_id||human.message_id,transactions_authorized:false});
      return {allowed:false,code:'MANUAL_TERMS_PRIORITY'};
    }
    return includePauseHistory?{allowed:true,pause_history:structuredClone(snapshot)}:{allowed:true};
  }
  return {check};
}
