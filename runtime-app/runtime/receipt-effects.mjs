// The platform ACK and its local follow-up are separate durable facts. Retrying
// this projection never calls a platform SDK or regenerates a delivery command.
export function manuallyDeliveredImage(row,result){
 const body=typeof row.body==='string'?JSON.parse(row.body):row.body;
 return row.type==='image'&&body?.notice_kind==='issuance'&&result?.status==='succeeded'&&typeof result.message_id==='string'&&!!result.message_id
  &&/^operator-manual-image-pixel-match:[a-f0-9]{64}$/u.test(result.evidence_ref||'');
}
export function createReceiptEffects({store,apply}){
 store.db.exec("CREATE TABLE IF NOT EXISTS receipt_effects(command_id TEXT PRIMARY KEY,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,next_at INTEGER NOT NULL,error TEXT);");
 const busy=new Set();
 function record(id,value,{converge=false}={}){
  const row=store.db.prepare('SELECT type,body,scope FROM commands WHERE id=?').get(id);if(!row)throw Error('UNKNOWN_COMMAND');
  if(!['pinduoduo','taobao'].includes(JSON.parse(row.body).identity?.platform))return {channel:false,result:store.receipt(id,value,{converge})};
  store.db.exec('BEGIN IMMEDIATE');try{
   const result=store.receipt(id,value,{project:false,converge});
   store.db.prepare("INSERT OR IGNORE INTO receipt_effects(command_id,status,next_at) VALUES(?,'pending',?)").run(id,Date.now());
   // A converged outcome supersedes the earlier unknown projection and must be
   // projected again; the effect row is still applied at most once per outcome.
   if(converge)store.db.prepare("UPDATE receipt_effects SET status='pending',attempts=0,next_at=?,error=NULL WHERE command_id=?").run(Date.now(),id);
   // A verified manual delivery can be reprojected after a temporary handoff.
   // This never reopens the image command; shipping uses its existing fixed key.
   const persisted=JSON.parse(store.db.prepare('SELECT receipt FROM commands WHERE id=?').get(id).receipt);
   if(manuallyDeliveredImage(row,persisted)&&JSON.stringify(persisted)===JSON.stringify(value))store.db.prepare("UPDATE receipt_effects SET status='pending',next_at=? WHERE command_id=? AND status='applied'").run(Date.now(),id);
   store.db.exec('COMMIT');return {channel:true,result};
  }catch(error){store.db.exec('ROLLBACK');throw error;}
 }
 async function applyOne(id){
  if(busy.has(id))return false;
  const effect=store.db.prepare("SELECT * FROM receipt_effects WHERE command_id=? AND status='pending'").get(id);if(!effect)return false;
  busy.add(id);
  store.db.prepare('UPDATE receipt_effects SET attempts=attempts+1,next_at=? WHERE command_id=?').run(Date.now()+10000,id);
  try{
   const row=store.db.prepare('SELECT * FROM commands WHERE id=?').get(id);if(!row?.receipt)throw Error('ACK_MISSING');
   const state=store.session(row.scope)?.state;if(state)store.save(row.scope,state);
   await apply(row,JSON.parse(row.receipt));
   store.db.prepare("UPDATE receipt_effects SET status='applied',error=NULL WHERE command_id=?").run(id);return true;
  }catch{
   const status=effect.attempts+1>=10?'review':'pending';
   store.db.prepare("UPDATE receipt_effects SET status=?,error='LOCAL_RECEIPT_EFFECT_FAILED' WHERE command_id=?").run(status,id);
   const row=store.db.prepare('SELECT scope,event_id FROM commands WHERE id=?').get(id);
   store.trace(row.scope,row.event_id,{type:'receipt_followup_deferred',command_id:id,attempt:effect.attempts+1,status,code:'LOCAL_RECEIPT_EFFECT_FAILED'});return false;
  }finally{busy.delete(id);}
 }
 async function tick(){const row=store.db.prepare("SELECT command_id FROM receipt_effects WHERE status='pending' AND next_at<=? ORDER BY next_at LIMIT 1").get(Date.now());return row?applyOne(row.command_id):false;}
 return {record,applyOne,tick};
}
