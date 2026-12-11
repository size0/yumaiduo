import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
export const trialIdentity=Object.freeze({platform:'xianyu',tenant_id:'107',shop_id:'2313315754',buyer_id:'2464035965'});
export function scopeKey(identity){return createHash('sha256').update(JSON.stringify([identity.platform,identity.tenant_id,identity.shop_id,identity.buyer_id,identity.chat_id])).digest('hex');}
export function checkIdentity(i){if(!i||Object.keys(trialIdentity).some(k=>i[k]!==trialIdentity[k])||typeof i.chat_id!=='string'||!/^\d{1,64}$/.test(i.chat_id))throw Error('TRIAL_SCOPE_REJECTED');return scopeKey(i);}
export class RuntimeStore{
  constructor(path){
    this.db=new DatabaseSync(path);this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS sessions(scope TEXT PRIMARY KEY,identity TEXT NOT NULL,state TEXT,human INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,scope TEXT NOT NULL,body TEXT NOT NULL,digest TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,error TEXT);
      CREATE TABLE IF NOT EXISTS trace(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT,event TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY,scope TEXT NOT NULL,event_id TEXT NOT NULL,type TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,receipt TEXT,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS references_store(id TEXT PRIMARY KEY,scope TEXT NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);`);
    this.db.exec('CREATE TABLE IF NOT EXISTS preview_sessions(id TEXT PRIMARY KEY,state TEXT NOT NULL);');
    this.db.exec("UPDATE events SET status='interrupted',error='process restarted during execution' WHERE status='running'; UPDATE commands SET status='unknown' WHERE status='running';");
  }
  accept(identity,event){
    const scope=checkIdentity(identity),body=JSON.stringify({identity,message:event}),digest=createHash('sha256').update(body).digest('hex'),id=scope+':'+event.id;
    const row=this.db.prepare('SELECT digest FROM events WHERE id=?').get(id);
    if(row){if(row.digest!==digest)throw Error('EVENT_ID_CONFLICT');return {accepted:true,duplicate:true,id};}
    this.db.exec('BEGIN IMMEDIATE');try{
      this.db.prepare('INSERT OR IGNORE INTO sessions(scope,identity) VALUES(?,?)').run(scope,JSON.stringify(identity));
      this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,NULL)').run(id,scope,body,digest,'pending',Date.now());this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}return {accepted:true,id};
  }
  session(scope){const r=this.db.prepare('SELECT * FROM sessions WHERE scope=?').get(scope);return r?{identity:JSON.parse(r.identity),state:r.state?JSON.parse(r.state):null,human:!!r.human}:null;}
  save(scope,state){
    const prior=this.session(scope)?.state;
    for(const offer of state.offers||[]){const old=prior?.offers?.find(o=>o.offer_id===offer.offer_id);if(old?.status==='delivered'){offer.status='delivered';offer.delivered_at=old.delivered_at;}}
    this.db.prepare('UPDATE sessions SET state=? WHERE scope=?').run(JSON.stringify(state),scope);
  }
  next(){
    const row=this.db.prepare("SELECT e.* FROM events e JOIN sessions s ON s.scope=e.scope WHERE e.status='pending' AND s.human=0 ORDER BY e.created,e.rowid LIMIT 1").get();
    if(!row)return null;this.db.prepare("UPDATE events SET status='running' WHERE id=? AND status='pending'").run(row.id);return {...row,...JSON.parse(row.body)};
  }
  finish(id,status,error=null){this.db.prepare('UPDATE events SET status=?,error=? WHERE id=?').run(status,error,id);}
  trace(scope,eventId,event){this.db.prepare('INSERT INTO trace(scope,event_id,event,at) VALUES(?,?,?,?)').run(scope,eventId,JSON.stringify(event),Date.now());}
  enqueue(scope,eventId,type,body,key=crypto.randomUUID()){
    if(this.session(scope)?.human)throw Error('HUMAN_TAKEOVER');
    if(type==='reprice'){
      const old=this.db.prepare("SELECT id FROM commands WHERE type='reprice' AND json_extract(body,'$.order_id')=? AND status IN ('pending','running','unknown') AND id!=?").get(body.order_id,key);
      if(old)throw Error('ORDER_OPERATION_UNRESOLVED');
    }
    this.db.prepare('INSERT OR IGNORE INTO commands VALUES(?,?,?,?,?,?,NULL,?)').run(key,scope,eventId,type,JSON.stringify(body),'pending',Date.now());return {operation_id:key,status:'pending',type};
  }
  claim(){
    const pending=this.db.prepare("SELECT * FROM commands WHERE status='pending'").all();
    for(const command of pending){
      const body=JSON.parse(command.body),session=this.session(command.scope),state=session?.state;
      const stale=body.requirement_version&&body.requirement_version!==state?.requirement_version;
      const badOrder=command.type==='reprice'&&(!state?.confirmation?.purchase_confirmed||state.confirmation.offer_id!==body.offer_id||state.bound_order?.order_id!==body.order_id||Date.parse(body.expires_at)<=Date.now());
      if(stale||badOrder)this.db.prepare("UPDATE commands SET status='cancelled' WHERE id=?").run(command.id);
    }
    const row=this.db.prepare("SELECT c.* FROM commands c JOIN sessions s ON s.scope=c.scope WHERE c.status='pending' AND s.human=0 AND NOT EXISTS(SELECT 1 FROM commands p WHERE p.event_id=c.event_id AND p.rowid<c.rowid AND p.status!='succeeded') ORDER BY c.created,c.rowid LIMIT 1").get();
    if(!row)return null;this.db.prepare("UPDATE commands SET status='running' WHERE id=? AND status='pending'").run(row.id);return {id:row.id,type:row.type,...JSON.parse(row.body)};
  }
  enqueueDelivery(scope,eventId,state,parts){
    this.db.exec('BEGIN IMMEDIATE');try{
      this.save(scope,state);
      for(const part of parts)this.enqueue(scope,eventId,part.type,{...part.body,delivery_parts:parts.length,requirement_version:state.requirement_version});
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  receipt(id,receipt){
    const row=this.db.prepare('SELECT * FROM commands WHERE id=?').get(id);if(!row)throw Error('UNKNOWN_COMMAND');
    if(row.receipt)return JSON.parse(row.receipt);
    if(!['succeeded','failed','unknown'].includes(receipt.status))throw Error('INVALID_RECEIPT');
    this.db.prepare('UPDATE commands SET status=?,receipt=? WHERE id=?').run(receipt.status,JSON.stringify(receipt),id);return receipt;
  }
  reference(scope,kind,value){const id=crypto.randomUUID();this.db.prepare('INSERT INTO references_store VALUES(?,?,?,?,?)').run(id,scope,kind,JSON.stringify(value),Date.now());return id;}
  getReference(scope,id){const r=this.db.prepare('SELECT * FROM references_store WHERE scope=? AND id=?').get(scope,id);if(!r)throw Error('UNKNOWN_REFERENCE');return {kind:r.kind,...JSON.parse(r.body)};}
  inspect(scope){return {session:this.session(scope),events:this.db.prepare('SELECT id,status,created,error FROM events WHERE scope=? ORDER BY created DESC LIMIT 50').all(scope),commands:this.db.prepare('SELECT id,type,status,receipt FROM commands WHERE scope=? ORDER BY created DESC LIMIT 50').all(scope),trace:this.db.prepare('SELECT event,at FROM trace WHERE scope=? ORDER BY id DESC LIMIT 100').all(scope).map(e=>({...e,event:JSON.parse(e.event)}))};}
  handoff(scope,human){this.db.prepare('UPDATE sessions SET human=? WHERE scope=?').run(human?1:0,scope);if(human)this.db.prepare("UPDATE commands SET status='cancelled' WHERE scope=? AND status='pending'").run(scope);}
  close(){this.db.close();}
}
