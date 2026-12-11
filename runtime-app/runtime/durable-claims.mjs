import {scopeKey} from './store.mjs';
import {createHash} from 'node:crypto';
const hash=x=>createHash('sha256').update(x).digest('hex');
const validId=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
export function createDurableClaims({store,now=Date.now}){
 store.db.exec(`CREATE TABLE IF NOT EXISTS channel_claim_journal(owner TEXT NOT NULL,claim_id TEXT NOT NULL,command_id TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,event_id TEXT NOT NULL,body_hash TEXT NOT NULL,ownership TEXT NOT NULL,state TEXT NOT NULL,wire TEXT,wire_hash TEXT,created INTEGER NOT NULL,expires INTEGER NOT NULL,error TEXT,PRIMARY KEY(owner,claim_id));`);
 store.db.exec('CREATE TABLE IF NOT EXISTS channel_claim_empty(owner TEXT NOT NULL,claim_id TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(owner,claim_id));CREATE INDEX IF NOT EXISTS channel_claim_empty_age ON channel_claim_empty(created);');
 store.db.exec('CREATE INDEX IF NOT EXISTS channel_claim_journal_deadlines ON channel_claim_journal(state,expires);');
 const active=new Set();let nextPrune=0;
 const get=(owner,id)=>store.db.prepare('SELECT * FROM channel_claim_journal WHERE owner=? AND claim_id=?').get(owner,id);
 function response(row,args,state,extra={}){return {ok:true,reconciled:true,recovery_kind:'DURABLE_REPLY_V1',...Object.fromEntries(['platform','tenant_id','shop_id'].map(k=>[k,args.binding[k]])),reply_consumer_id:args.consumer,claim_id:args.claimId,claim_state:state,commands:[],unresolved_commands:row?[{command_id:'agent_'+row.command_id,status:'unknown',...JSON.parse(row.ownership)}]:[],...extra};}
 function review(row,args,code){store.db.exec('BEGIN IMMEDIATE');try{store.db.prepare("UPDATE channel_claim_journal SET state='review',wire=NULL,error=? WHERE owner=? AND claim_id=?").run(code,row.owner,row.claim_id);store.db.prepare("UPDATE commands SET status='unknown' WHERE id=? AND status='running' AND receipt IS NULL AND type!='goods_card'").run(row.command_id);store.trace(row.scope,row.event_id,{type:'durable_claim_review',command_id:row.command_id,code});store.db.exec('COMMIT');}catch(e){store.db.exec('ROLLBACK');throw e;}return response(row,args,'REVIEW',{code});}
 async function run(args){
  const {binding,consumer,claimId,scopes,authorize,produce}=args;
  if(binding?.platform!=='pinduoduo'||!validId(claimId)||typeof consumer!=='string'||!consumer||consumer.length>200)throw Error('DURABLE_CLAIM_INVALID');
  if(now()>=nextPrune){store.db.prepare('DELETE FROM channel_claim_empty WHERE rowid IN (SELECT rowid FROM channel_claim_empty WHERE created<? LIMIT 1000)').run(now()-7*86400000);nextPrune=now()+300000;}
  const owner=JSON.stringify([binding.platform,binding.tenant_id,binding.shop_id,binding.binding_id??'',consumer]),key=owner+':'+claimId;
  if(store.db.prepare('SELECT 1 FROM channel_claim_empty WHERE owner=? AND claim_id=?').get(owner,claimId))return response(null,args,'EMPTY');
  let row=get(owner,claimId),original=false,command;
  const empty=()=>store.db.prepare('INSERT OR IGNORE INTO channel_claim_empty VALUES(?,?,?)').run(owner,claimId,now());
  if(!row){
   store.db.exec('BEGIN IMMEDIATE');try{
    row=get(owner,claimId);
    if(!row&&!args.resumeOnly&&!store.db.prepare('SELECT 1 FROM channel_claim_empty WHERE owner=? AND claim_id=?').get(owner,claimId)){command=store.claim({scopes,consumer});if(command){const c=store.db.prepare('SELECT * FROM commands WHERE id=?').get(command.id),event=JSON.parse(store.db.prepare('SELECT body FROM events WHERE id=?').get(c.event_id).body),identity=JSON.parse(c.body).identity;
     if(scopeKey(identity)!==c.scope||scopeKey(event.identity)!==c.scope||event.message.reply_consumer_id!==consumer||['platform','tenant_id','shop_id'].some(k=>identity[k]!==binding[k]))throw Error('DURABLE_OWNER_MISMATCH');
     const ownership=JSON.stringify({buyer_id:identity.buyer_id,source_event_id:event.message.id});
     store.db.prepare("INSERT INTO channel_claim_journal VALUES(?,?,?,?,?,?,?,'preparing',NULL,NULL,?,?,NULL)").run(owner,claimId,c.id,c.scope,c.event_id,hash(c.body),ownership,now(),now()+300000);row=get(owner,claimId);original=true;}}
    if(!row)empty();
    store.db.exec('COMMIT');
   }catch(e){store.db.exec('ROLLBACK');throw e;}
   if(!row)return {...await produce(null),...response(null,args,'EMPTY')};
  }
  if(!scopes.includes(row.scope))return review(row,args,'DURABLE_CLAIM_SCOPE_CHANGED');
  if(active.has(key))return response(row,args,'WAITING',{poll_after_ms:1000});
  const current=()=>store.db.prepare('SELECT * FROM commands WHERE id=?').get(row.command_id);
  let c=current();
  if(c?.receipt&&['succeeded','failed','unknown'].includes(c.status)){store.db.prepare("UPDATE channel_claim_journal SET state='resolved',wire=NULL WHERE owner=? AND claim_id=?").run(owner,claimId);return response(row,args,'RESOLVED',{result_status:c.status});}
  if(row.state==='review')return response(row,args,'REVIEW',{code:row.error});
  // A human hold exempts its own takeover notice, exactly like the plain claim
  // path does. Only that one command may pass while the session is human.
  const humanHold=store.session(row.scope)?.human;
  const humanNotice=humanHold&&!!store.db.prepare('SELECT 1 FROM human_holds WHERE scope=? AND notice_id=?').get(row.scope,row.command_id);
  if(!c||c.scope!==row.scope||c.event_id!==row.event_id||hash(c.body)!==row.body_hash||c.status!=='running'||c.receipt||(humanHold&&!humanNotice)||now()>row.expires)return review(row,args,'DURABLE_CLAIM_CONTEXT_CHANGED');
  if(!original&&row.state==='preparing')return review(row,args,'DURABLE_PREPARATION_INTERRUPTED');
  active.add(key);
  try{
   let wire;
   if(original){
    wire=await produce(command);
    c=current();
    if(c?.status==='pending'&&!c.receipt&&wire?.commands?.length===0){
      store.db.exec('BEGIN IMMEDIATE');try{store.db.prepare("DELETE FROM channel_claim_journal WHERE owner=? AND claim_id=? AND state='preparing' AND wire IS NULL").run(owner,claimId);empty();store.db.exec('COMMIT');}catch(e){store.db.exec('ROLLBACK');throw e;}
      return {...wire,...response(null,args,'EMPTY'),...(wire.poll_after_ms?{poll_after_ms:wire.poll_after_ms}:{})};
    }
    if(!c||c.status!=='running'||c.receipt||hash(c.body)!==row.body_hash||store.session(row.scope)?.human)return review(row,args,'DURABLE_PREPARATION_CONTEXT_CHANGED');
    if(wire?.commands?.length!==1||wire.commands[0].command_id!=='agent_'+row.command_id)throw Error('DURABLE_WIRE_INVALID');
    const expiry=Date.parse(wire.commands[0].expires_at);if(!Number.isFinite(expiry)||expiry<=now())throw Error('DURABLE_WIRE_EXPIRED');
    row.expires=Math.min(row.expires,expiry);
    store.db.prepare("UPDATE channel_claim_journal SET state='ready',wire=?,wire_hash=?,expires=? WHERE owner=? AND claim_id=? AND state='preparing'").run(JSON.stringify(wire),hash(JSON.stringify(wire)),row.expires,owner,claimId);
    store.trace(row.scope,row.event_id,{type:'durable_claim_prepared',command_id:row.command_id,elapsed_ms:now()-row.created});
   }else{
    if(row.state!=='ready'||!row.wire||hash(row.wire)!==row.wire_hash)return review(row,args,'DURABLE_WIRE_MISSING');
    const auth=await authorize(row.command_id);c=current();
    if(auth?.allowed!==true||!c||c.status!=='running'||c.receipt||hash(c.body)!==row.body_hash||store.session(row.scope)?.human||now()>row.expires)return review(row,args,'DURABLE_RECOVERY_NOT_AUTHORIZED');
    wire=JSON.parse(row.wire);
    store.trace(row.scope,row.event_id,{type:'durable_claim_envelope_recovered',command_id:row.command_id,platform_operation_retried:false});
   }
   return {...wire,...response(row,args,'READY',{commands:wire.commands,runtime_events:wire.runtime_events,unresolved_commands:[]})};
  }catch(e){review(row,args,'DURABLE_PREPARATION_FAILED');throw e;}finally{active.delete(key);}
 }
 function expireOne(){
  const row=store.db.prepare("SELECT * FROM channel_claim_journal WHERE state IN ('preparing','ready') AND expires<? ORDER BY expires LIMIT 1").get(now());
  if(!row)return false;
  if(active.has(row.owner+':'+row.claim_id))return false;
  const terminal=store.db.prepare('SELECT status,receipt FROM commands WHERE id=?').get(row.command_id);
  if(terminal?.receipt&&['succeeded','failed','unknown'].includes(terminal.status)){store.db.prepare("UPDATE channel_claim_journal SET state='resolved',wire=NULL WHERE owner=? AND claim_id=?").run(row.owner,row.claim_id);return true;}
  const parts=JSON.parse(row.owner);review(row,{binding:{platform:parts[0],tenant_id:parts[1],shop_id:parts[2]},consumer:parts[4],claimId:row.claim_id},'DURABLE_CLAIM_EXPIRED');return true;
 }
 return {run,expireOne};
}
