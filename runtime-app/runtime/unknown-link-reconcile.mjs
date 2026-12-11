// A ticket link whose send result is unknown may never have reached the buyer.
// Confirm it against the verified conversation view, then retry exactly once.
const TICKET_LINK=/https?:\/\/|取票码|取票链接|取票图片/u;
export function reconcileUnknownTicketLink(store,scope,identity,state,eventId,now=Date.now()){
 const history=state?.conversation_observation;
 if(!history||history.status!=='verified'||history.task_id!==state.task_id)return 0;
 const expected=identity.platform==='xianyu'?!!history.source:history.source===(identity.platform==='pinduoduo'?'pdd_official_partial':'taobao_official_partial');
 if(!expected||!Array.isArray(history.messages))return 0;
 const captured=Date.parse(history.captured_at);
 if(!Number.isFinite(captured)||captured>now+2000||now-captured>900000)return 0;
 let changed=0;
 const rows=store.db.prepare("SELECT id,body,created FROM commands WHERE scope=? AND type='text' AND status='unknown' AND created>? ORDER BY created DESC LIMIT 5").all(scope,now-1800000);
 for(const row of rows){
  const body=JSON.parse(row.body),text=String(body.text||'');
  if(!TICKET_LINK.test(text)||body.manual_quote_message_id||body.notice_kind)continue;
  if(captured<row.created)continue;
  const seen=history.messages.some(message=>message.direction==='outbound'&&typeof message.text==='string'&&message.text.trim()===text.trim()&&Date.parse(message.sent_at)>=row.created-5000);
  if(seen){
   store.db.prepare("UPDATE commands SET status='succeeded' WHERE id=? AND status='unknown'").run(row.id);
   store.trace(scope,eventId,{type:'ticket_link_confirmed',command_id:row.id});
   changed++;continue;
  }
  store.db.prepare("UPDATE commands SET status='failed' WHERE id=? AND status='unknown'").run(row.id);
  store.enqueue(scope,eventId,'text',{...body,text,link_retry_of:row.id,not_before:now},'link-retry-'+row.id);
  store.trace(scope,eventId,{type:'ticket_link_retried',command_id:row.id});
  changed++;
 }
 return changed;
}