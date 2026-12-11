import {createHash} from 'node:crypto';
import {templateText} from './feature-policy.mjs';
import {scopeKey} from './store.mjs';
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const buyerKey=i=>hash([i.platform,i.tenant_id,i.shop_id,i.buyer_id]);
const quoteOnly=cfg=>(cfg.channel_reception||cfg.features?.channel_reception)?.reply_mode==='仅报价卡片';
function policy(cfg){
 const r=cfg.features?.reply||{};
 return {enabled:r.greeting_configured===true,hours:r.greeting_interval_hours,types:r.greeting_message_types,text:cfg.notices?.greeting_notice?.trim()||''};
}
export function createGreetings({store}){
 store.db.exec('CREATE TABLE IF NOT EXISTS greeting_receipts(command_id TEXT PRIMARY KEY,buyer_key TEXT NOT NULL,delivered_at INTEGER NOT NULL);');
 store.db.exec("CREATE INDEX IF NOT EXISTS greeting_receipts_by_buyer ON greeting_receipts(buyer_key,delivered_at); CREATE INDEX IF NOT EXISTS greeting_commands_by_buyer ON commands(json_extract(body,'$.greeting_buyer'),status) WHERE json_extract(body,'$.notice_kind')='greeting';");
 function queue(identity,eventId,message,state,cfg){
  if(identity.platform!=='xianyu')return;
  const p=policy(cfg),kind=message.image_url?'图片':'文字',key=buyerKey(identity);
  if(!p.enabled||!p.text||!Number.isInteger(p.hours)||p.hours<0||p.hours>48||!p.types?.includes(kind)||quoteOnly(cfg))return;
  const blocked=store.db.prepare("SELECT 1 FROM commands WHERE json_extract(body,'$.notice_kind')='greeting' AND json_extract(body,'$.greeting_buyer')=? AND (status IN ('pending','running','unknown') OR status='succeeded' AND NOT EXISTS(SELECT 1 FROM greeting_receipts g WHERE g.command_id=commands.id))").get(key);
  if(blocked)return;
  const last=store.db.prepare('SELECT max(delivered_at) at FROM greeting_receipts WHERE buyer_key=?').get(key).at;
  if(last!=null&&Date.now()-last<p.hours*3600000)return;
  const source=store.db.prepare("SELECT body FROM commands WHERE event_id=? AND type IN ('text','image')").all(eventId);
  if(!source.length)return;
  const id='greeting:'+eventId;
  store.enqueue(scopeKey(identity),id,'text',{
   identity,text:templateText(p.text,state),notice_kind:'greeting',reply_kind:'consultation',greeting_buyer:key,greeting_policy:hash(p),source_event_id:eventId,
   requirement_version:state.requirement_version,not_before:Math.max(Date.now(),...source.map(c=>JSON.parse(c.body).not_before||0))},id);
 }
 function authorize(command,cfg){
  if(command.identity?.platform!=='xianyu')return false;
  if(command.notice_kind!=='greeting'||command.greeting_buyer!==buyerKey(command.identity)||command.greeting_policy!==hash(policy(cfg))||quoteOnly(cfg))return false;
  const parts=store.db.prepare("SELECT status,receipt FROM commands WHERE event_id=? AND type IN ('text','image')").all(command.source_event_id);
  return parts.length>0&&parts.every(c=>c.status==='succeeded'&&JSON.parse(c.receipt||'{}').message_id);
 }
 function receipt(command,result){
  if(command.notice_kind==='greeting'&&result.status==='succeeded'&&result.message_id)
   store.db.prepare('INSERT OR IGNORE INTO greeting_receipts VALUES(?,?,?)').run(command.id,command.greeting_buyer,Date.now());
 }
 return {queue,authorize,receipt};
}
