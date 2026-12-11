import {createHash} from 'node:crypto';
import {PaymentNoticeOutbox} from './payment-outbox.mjs';
// Persist the SDK outcome before returning it over HTTP. Receipt retries never
// execute SDK operations. An interrupted reservation remains UNKNOWN.
export class AgentReceiptOutbox{
 constructor(path){
  this.db=new PaymentNoticeOutbox(path).db;
  this.db.exec("CREATE TABLE IF NOT EXISTS agent_command_receipts(id TEXT PRIMARY KEY,digest TEXT NOT NULL,state TEXT NOT NULL,receipt TEXT,next_at INTEGER NOT NULL);");
  this.db.prepare("UPDATE agent_command_receipts SET state='pending',receipt=? WHERE state='reserved' AND receipt IS NULL").run(JSON.stringify({status:'unknown',code:'COMMAND_EXECUTION_INTERRUPTED'}));
 }
 reserve(command){
  if(typeof command?.id!=='string'||!command.id||command.id.length>200)throw Error('COMMAND_RECEIPT_ID_INVALID');
  const digest=createHash('sha256').update(JSON.stringify(command)).digest('hex'),row=this.db.prepare('SELECT digest FROM agent_command_receipts WHERE id=?').get(command.id);
  if(row){if(row.digest!==digest)throw Error('COMMAND_RECEIPT_CONFLICT');return false;}
  this.db.prepare("INSERT INTO agent_command_receipts VALUES(?,?,'reserved',NULL,0)").run(command.id,digest);return true;
 }
 finish(id,receipt){
  if(receipt?.status==='deferred'){this.db.prepare("DELETE FROM agent_command_receipts WHERE id=? AND state='reserved' AND receipt IS NULL").run(id);return;}
  if(!['succeeded','failed','unknown'].includes(receipt?.status))throw Error('COMMAND_RECEIPT_INVALID');
  const changed=this.db.prepare("UPDATE agent_command_receipts SET state='pending',receipt=?,next_at=0 WHERE id=? AND state='reserved' AND receipt IS NULL").run(JSON.stringify(receipt),id);
  if(!changed.changes)throw Error('COMMAND_RECEIPT_NOT_RESERVED');
 }
 next(){const r=this.db.prepare("SELECT id,receipt FROM agent_command_receipts WHERE state='pending' AND next_at<=? ORDER BY next_at,rowid LIMIT 1").get(Date.now());if(!r)return null;this.db.prepare('UPDATE agent_command_receipts SET next_at=? WHERE id=?').run(Date.now()+3000,r.id);return {id:r.id,receipt:JSON.parse(r.receipt)};}
 accepted(id){this.db.prepare("UPDATE agent_command_receipts SET state='posted' WHERE id=? AND state='pending'").run(id);}
 close(){this.db.close();}
}
