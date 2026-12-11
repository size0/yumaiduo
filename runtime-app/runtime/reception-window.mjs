// Images, orders and system events retain their original identities.
import {textOnly,catchUpText,catchUpPlatform} from './inquiry-fragments.mjs';
// 图片可以开启接收窗口：紧随其后的补充文字并入同一轮；
// 每条消息的身份仍完整保留在 sources 里。
export const mediaMessage=m=>!!m&&!m.kind&&!m.order_id&&typeof m.image_url==='string'&&m.image_url!=='';
const productKey=m=>m.product_context?JSON.stringify([m.product_context.item_id,m.product_context.source]):'';
export function claimReceptionEvent(store,waitingUntil,now=Date.now(),activeScopes=new Set()){
  const rows=store.db.prepare("SELECT e.*,coalesce(d.not_before,0) scheduled_not_before FROM events e JOIN sessions s ON s.scope=e.scope LEFT JOIN event_schedule d ON d.event_id=e.id WHERE e.status='pending' AND s.human=0 ORDER BY e.created,e.rowid").all(),seen=new Set();
  const eligible=[];
  for(const row of rows){
    if(activeScopes.has(row.scope))continue;
    const body=JSON.parse(row.body),independent=body.message.kind==='order_paid';
    if(!independent){if(seen.has(row.scope))continue;seen.add(row.scope);if((waitingUntil.get(row.scope)||0)>now||row.scheduled_not_before>now)continue;}
    else if(row.scheduled_not_before>now)continue;
    eligible.push({...row,...body,queuePriority:now-row.created>=60000?0:independent?1:2});
  }
  eligible.sort((a,b)=>a.queuePriority-b.queuePriority||a.created-b.created);
  for(const row of eligible){
    const update=store.db.prepare("UPDATE events SET status='running' WHERE id=? AND status='pending'").run(row.id);
    if(update.changes)return row;
  }
  return null;
}
// With no configured debounce, combine only short inquiry fragments that are
// already in the queue. Confirmations and order actions get their own turns.

export function collectReceptionText(store,event,seconds,now=Date.now(),interceptKeyword='',options={}){
  const catchUp=seconds===0&&options.catchUp===true&&catchUpPlatform(event.identity.platform);
  const standalone=options.standalone||(()=>false);
  if(!Number.isInteger(seconds)||seconds<0||seconds>300||(!textOnly(event.message)&&!mediaMessage(event.message))||seconds===0&&!catchUp)return {waiting:false,event};
  if(catchUp&&!catchUpText(event.message,standalone))return {waiting:false,event};
  const rows=store.db.prepare("SELECT rowid,id,body,created,status FROM events WHERE scope=? AND (status='pending' OR id=?) ORDER BY created,rowid LIMIT ?").all(event.scope,event.id,catchUp?4:-1);
  if(rows[0]?.id!==event.id)throw Error('RECEPTION_EVENT_ORDER_CHANGED');
  const batch=[];let length=0,barrier=false;
  for(const row of rows){
    const body=JSON.parse(row.body);
    if(catchUp&&(!catchUpText(body.message,standalone)||row.created-event.created>8000)){barrier=true;break;}
    const opener=batch.length===0&&row.id===event.id&&mediaMessage(body.message);
    if(!opener&&(!textOnly(body.message)||(interceptKeyword&&body.message.text.trim()===interceptKeyword)||productKey(body.message)!==productKey(event.message)||body.message.reply_consumer_id!==event.message.reply_consumer_id||length+body.message.text.length>16000)){barrier=true;break;}
    batch.push({...row,...body});length+=body.message.text.length;
  }
  if(!batch.length)return {waiting:false,event};
  const last=batch.at(-1),deadline=last.created+seconds*1000;
  if(!catchUp&&!barrier&&now<deadline){store.finish(event.id,'pending');return {waiting:true,deadline};}
  if(batch.length===1)return {waiting:false,event};
  const sources=batch.map(row=>({event_id:row.id,message_id:row.message.id,received_at:row.created}));
  store.db.exec('BEGIN IMMEDIATE');
  try{
    for(const row of batch){
      const status=row.id===last.id?'running':'merged',expected=row.id===event.id?'running':'pending';
      const result=store.db.prepare('UPDATE events SET status=? WHERE id=? AND status=?').run(status,row.id,expected);
      if(result.changes!==1)throw Error('RECEPTION_EVENT_CHANGED');
    }
    store.trace(event.scope,last.id,{type:'reception_text_batch',sources});
    store.db.exec('COMMIT');
  }catch(error){store.db.exec('ROLLBACK');throw error;}
  const parts=batch.map(row=>row.message.text).filter(Boolean);
  // 合并多条独立消息时标注条数与顺序，避免被读成一句话。
  const merged={...last.message,text:parts.length>1?`（买家连续发来 ${parts.length} 条消息，按顺序如下）\n`+parts.map((t,i)=>`${i+1}. ${t}`).join('\n'):(parts[0]??'')};
  if(!merged.image_url&&batch[0].message.image_url)merged.image_url=batch[0].message.image_url;
  return {waiting:false,received_at:batch[0].created,sources,event:{...event,...last,message:merged}};
}
