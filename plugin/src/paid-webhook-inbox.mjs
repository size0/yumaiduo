import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,openSync,closeSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {createHash} from 'node:crypto';

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
 ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
// Verified webhook ingress only. Historical/manual recovery is never replayed.
export function createPaidWebhookInbox({path,tenant,dispatch,now=Date.now,report=console.info}){
 let db,busy=false;
 const database=()=>{
  if(db)return db;
  if(path!==':memory:'){mkdirSync(dirname(path),{recursive:true,mode:0o700});closeSync(openSync(path,'a',0o600));chmodSync(path,0o600);}
  db=new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000; CREATE TABLE IF NOT EXISTS paid_ingress(id TEXT PRIMARY KEY,scope TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,received INTEGER NOT NULL,next_at INTEGER NOT NULL,attempts INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS paid_ingress_holds(scope TEXT PRIMARY KEY,reason TEXT NOT NULL);");
  return db;
 };
 const scope=event=>{
  const p=event?.payload;
  if(String(event?.tenantId)!==tenant||typeof p?.accountUnb!=='string'||!/^\d{1,64}$/.test(p.accountUnb)||typeof p?.orderId!=='string'||!/^\d{1,64}$/.test(p.orderId))throw Error('PAID_INGRESS_SCOPE_INVALID');
  return `${tenant}:${p.accountUnb}:${p.orderId}`;
 };
 const audit=(id,status)=>report('paid webhook inbox',JSON.stringify({event_hash:createHash('sha256').update(id).digest('hex').slice(0,16),status}));
 function observe(event){
  if(!['order.shipped','order.finished','order.closed'].includes(event?.event)&&!event?.event?.startsWith('order.refund.'))return;
  // Persist a sticky hold even if downstream lifecycle handling fails.
  const key=scope(event);
  database().prepare('INSERT OR IGNORE INTO paid_ingress_holds VALUES(?,?)').run(key,event.event);
 }
 function accept(event){
  if(event?.event!=='order.paid')return null;
  const key=scope(event);
  if(typeof event.id!=='string'||!event.id||event.id.length>200||!Number.isSafeInteger(event.ts))throw Error('PAID_INGRESS_EVENT_INVALID');
  const body=JSON.stringify(canonical(event)),store=database();
  const old=store.prepare('SELECT body FROM paid_ingress WHERE id=?').get(event.id);
  if(old&&old.body!==body)throw Error('PAID_INGRESS_EVENT_CONFLICT');
  store.prepare("INSERT OR IGNORE INTO paid_ingress VALUES(?,?,?,'pending',?,?,0)").run(event.id,key,body,now(),now());
  return {status:202,data:{ok:true,accepted:true,durable:true}};
 }
 async function poll(){
  if(busy)return;
  database();
  busy=true;
  try{
   const row=db.prepare("SELECT * FROM paid_ingress WHERE status='pending' AND next_at<=? ORDER BY received,rowid LIMIT 1").get(now());
   if(!row)return;
   const event=JSON.parse(row.body);
   const permitted=()=>!db.prepare('SELECT 1 FROM paid_ingress_holds WHERE scope=?').get(row.scope)&&now()-event.ts<=120000&&event.ts<=now()+300000;
   if(!permitted()){db.prepare("UPDATE paid_ingress SET status='held_review' WHERE id=?").run(row.id);audit(row.id,'held_review');return;}
   try{
    const result=await dispatch(event,permitted);
    if(result?.status<200||result?.status>=300||!result?.data||result.data.accepted!==true)throw Error('PAID_INGRESS_DISPATCH_UNCONFIRMED');
    const status=result.data.held===true?'held_review':'accepted';
    db.prepare('UPDATE paid_ingress SET status=? WHERE id=?').run(status,row.id);audit(row.id,status);
   }catch(error){
    const attempts=row.attempts+1,delay=Math.max(Math.min(300000,5000*2**Math.min(attempts-1,6)),Math.min(3600000,Math.max(0,Number(error?.retryAfterMs)||0)));
    db.prepare('UPDATE paid_ingress SET attempts=?,next_at=? WHERE id=?').run(attempts,now()+delay,row.id);audit(row.id,'retry_deferred');
   }
  }finally{busy=false;}
 }
 return {accept,observe,poll,snapshot:()=>db?db.prepare('SELECT status,count(*) AS count FROM paid_ingress GROUP BY status').all():[],close(){if(busy)throw Error('PAID_INGRESS_BUSY');db?.close();db=undefined;}};
}
