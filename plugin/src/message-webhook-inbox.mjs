import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,openSync,closeSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {createHash} from 'node:crypto';
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const wire=v=>JSON.stringify(canonical(v));
const hash=v=>createHash('sha256').update(v).digest('hex');
const fail=code=>Object.assign(Error(code),{code});

// Only authenticated, agent-owned IM enters this inbox. Payment/refund routes
// retain their independent queues and all original authorization checks.
export function createMessageWebhookInbox({path,tenant,normalize,dispatch,enabled,cutoverAt,now=Date.now,maxParallel=4,report=console.info,openDatabase=p=>new DatabaseSync(p)}){
 let db,paused=false;const active=new Map();
 if(!Number.isSafeInteger(cutoverAt)||cutoverAt<=0)throw fail('IM_INGRESS_CUTOVER_REQUIRED');
 if(!Number.isSafeInteger(maxParallel)||maxParallel<1||maxParallel>8)throw fail('IM_INGRESS_CONCURRENCY_INVALID');
 const database=()=>{
  if(db)return db;
  if(path!==':memory:'){mkdirSync(dirname(path),{recursive:true,mode:0o700});closeSync(openSync(path,'a',0o600));chmodSync(path,0o600);}
  const candidate=openDatabase(path);try{candidate.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA busy_timeout=1000;
   CREATE TABLE IF NOT EXISTS im_meta(key TEXT PRIMARY KEY,value INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS im_inbox(message_key TEXT PRIMARY KEY,scope TEXT NOT NULL,input TEXT NOT NULL,semantic_digest TEXT NOT NULL,event_id TEXT NOT NULL,source_ts INTEGER NOT NULL,received INTEGER NOT NULL,deadline INTEGER NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL,next_at INTEGER NOT NULL,last_code TEXT);
   CREATE TABLE IF NOT EXISTS im_alias(event_id TEXT PRIMARY KEY,message_key TEXT NOT NULL,body_digest TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS im_pending ON im_inbox(status,next_at,received);
   CREATE INDEX IF NOT EXISTS im_scope ON im_inbox(scope,status,received);
   UPDATE im_inbox SET status='pending' WHERE status='forwarding';`);
  candidate.prepare("INSERT OR IGNORE INTO im_meta VALUES('cutover',?)").run(cutoverAt);const epoch=candidate.prepare("SELECT value FROM im_meta WHERE key='cutover'").get().value;if(!Number.isSafeInteger(epoch)||epoch<=0)throw fail('IM_INGRESS_CUTOVER_INVALID');db=candidate;return db;}catch(error){candidate.close();throw error;}
 };
 const audit=(row,status,code)=>report('message webhook inbox',JSON.stringify({event_id:/^[a-f0-9]{64}$/.test(row.event_id)?row.event_id:hash(row.event_id).slice(0,16),scope_hash:hash(row.scope).slice(0,16),status,...(code?{code}:{})}));
 const fresh=row=>Number.isSafeInteger(row.source_ts)&&row.source_ts>=database().prepare("SELECT value FROM im_meta WHERE key='cutover'").get().value&&row.source_ts<=now()+5000&&now()<=row.deadline;
 function accept(event){
  if(event?.event!=='im.message.received'||String(event.tenantId)!==tenant)return null;
  const input=normalize(event);if(!input)return null;
  if(typeof event.id!=='string'||!event.id||event.id.length>200)throw fail('IM_INGRESS_EVENT_INVALID');
  const i=input.identity,m=input.message;
  if(!i||i.tenant_id!==tenant||!['shop_id','buyer_id','chat_id'].every(k=>typeof i[k]==='string'&&/^\d{1,64}$/.test(i[k]))||typeof m?.id!=='string'||!m.id||m.id.length>200)throw fail('IM_INGRESS_SCOPE_INVALID');
  const scope=wire([tenant,i.shop_id,i.buyer_id]),key=wire([scope,m.id]),body=wire(event),semantic=wire(input),store=database(),clock=now();
  const row={message_key:key,scope,event_id:event.id,source_ts:Number.isSafeInteger(event.ts)?event.ts:0,deadline:Number.isSafeInteger(event.ts)?Math.min(event.ts,clock)+120000:0};
  store.exec('BEGIN IMMEDIATE');
  try{
   const alias=store.prepare('SELECT * FROM im_alias WHERE event_id=?').get(event.id);
   const previous=store.prepare('SELECT * FROM im_inbox WHERE message_key=?').get(key);
   if(alias&&(alias.message_key!==key||alias.body_digest!==hash(body))||previous&&previous.semantic_digest!==hash(semantic))throw fail('IM_INGRESS_CONFLICT');
   if(!previous)store.prepare('INSERT INTO im_inbox VALUES(?,?,?,?,?,?,?,?,?,0,?,NULL)').run(key,scope,body,hash(semantic),event.id,row.source_ts,clock,row.deadline,fresh(row)?'pending':'held_expired',clock);
   store.prepare('INSERT OR IGNORE INTO im_alias VALUES(?,?,?)').run(event.id,key,hash(body));store.exec('COMMIT');
   const status=previous?.status||(fresh(row)?'pending':'held_expired');
   return {status:202,data:{ok:true,accepted:true,durable:true,duplicate:!!previous,held:status.startsWith('held_')}};
  }catch(e){store.exec('ROLLBACK');throw e;}
 }
 function poll(){
  if(paused||!enabled())return Promise.resolve();const store=database(),started=[];
  const rows=store.prepare("SELECT r.rowid,r.* FROM im_inbox r WHERE r.status='pending' AND (r.next_at<=? OR r.deadline<?) AND NOT EXISTS (SELECT 1 FROM im_inbox earlier WHERE earlier.scope=r.scope AND earlier.status IN ('pending','forwarding') AND (earlier.received<r.received OR earlier.received=r.received AND earlier.rowid<r.rowid)) ORDER BY r.received,r.rowid LIMIT 1000").all(now(),now());
  const seen=new Set();
  for(const row of rows){
   if(active.size>=maxParallel)break;
   if(active.has(row.scope)||seen.has(row.scope))continue;seen.add(row.scope);
   if(!fresh(row)){store.prepare("UPDATE im_inbox SET status='held_expired' WHERE message_key=?").run(row.message_key);audit(row,'held_expired');continue;}
   if(row.next_at>now())continue;
   store.prepare("UPDATE im_inbox SET status='forwarding' WHERE message_key=? AND status='pending'").run(row.message_key);
   const gate=()=>!paused&&enabled()&&fresh(row);
   const work=Promise.resolve().then(async()=>{
    try{
     if(!gate()){store.prepare("UPDATE im_inbox SET status='pending' WHERE message_key=?").run(row.message_key);return;}
     const ingress={schema_version:1,source_event_id:row.event_id,source_message_id:JSON.parse(row.input).payload.remoteMessageId,source_ts:row.source_ts,received_at:row.received,deadline_at:row.deadline,cutover_at:store.prepare("SELECT value FROM im_meta WHERE key='cutover'").get().value};
     const result=await dispatch(JSON.parse(row.input),gate,ingress);
     if(result?.status<200||result?.status>=300||result?.data?.accepted!==true)throw fail('IM_INGRESS_DISPATCH_UNCONFIRMED');
     const status=result.data.held===true||result.data.reason==='IM_INGRESS_EXPIRED'?'held_review':'accepted';
     store.prepare('UPDATE im_inbox SET status=? WHERE message_key=?').run(status,row.message_key);audit(row,status);
    }catch(error){
     const status=error?.diagnostic?.http_status;
     if([400,403,409,422].includes(status)){store.prepare("UPDATE im_inbox SET status='held_review',last_code=? WHERE message_key=?").run('RUNTIME_REJECTED_'+status,row.message_key);audit(row,'held_review','RUNTIME_REJECTED_'+status);return;}
     const attempts=row.attempts+1,delay=Math.max(Math.min(60000,5000*2**Math.min(attempts-1,4)),Math.min(3600000,Math.max(0,Number(error?.retryAfterMs)||0)));
     const code=/^[A-Z0-9_]{1,80}$/.test(error?.code||error?.message||'')?(error.code||error.message):'FORWARD_UNCONFIRMED';
     store.prepare("UPDATE im_inbox SET status='pending',attempts=?,next_at=?,last_code=? WHERE message_key=?").run(attempts,now()+delay,code,row.message_key);audit(row,'retry_deferred',code);
    }finally{active.delete(row.scope);}
   });active.set(row.scope,work);started.push(work);
  }
  return Promise.all(started);
 }
 return {accept,poll,pause(){paused=true;},resume(){paused=false;},snapshot(){return {paused,inFlight:active.size,cutover_at:db?db.prepare("SELECT value FROM im_meta WHERE key='cutover'").get().value:null,counts:db?Object.fromEntries(db.prepare('SELECT status,count(*) AS count FROM im_inbox GROUP BY status').all().map(r=>[r.status,r.count])):{}};},close(){if(active.size)throw fail('IM_INGRESS_BUSY');db?.close();db=undefined;}};
}
