import {checkIdentity} from './store.mjs';
import {selectOrderObservation,sameOrderIdentity,orderObservationSignature} from './order-context.mjs';
import {observeConversation} from './conversation-observation.mjs';
// Operator-only observation repair. It never constructs RuntimeStore (whose
// startup recovery mutates running commands), enqueues or alters transaction rows.
export function reconcileOrderContext(store,{identity,facts,source_message_id,history,expected_state}){
 const scope=checkIdentity(identity),row=store.db.prepare('SELECT identity,state FROM sessions WHERE scope=?').get(scope);
 if(!row||row.state!==expected_state||!sameOrderIdentity(JSON.parse(row.identity),identity))throw Error('RECONCILIATION_STATE_CHANGED');
 const source=store.db.prepare('SELECT body,created FROM events WHERE scope=? AND id=?').get(scope,scope+':'+source_message_id);
 const inbound=source?JSON.parse(source.body):null;
 if(!inbound||!sameOrderIdentity(inbound.identity,identity)||inbound.message?.id!==source_message_id||inbound.message.order_id!==facts.order_id)throw Error('RECONCILIATION_ORDER_SOURCE_MISSING');
 if(![2,3,4].includes(facts.status))throw Error('RECONCILIATION_PAID_ORDER_REQUIRED');
 const state=JSON.parse(row.state),priorSignature=orderObservationSignature(state);
 const selected=selectOrderObservation(state,identity,facts,{kind:'operator_reconciliation',message_id:source_message_id,received_at:inbound.message.received_at??source.created});
 if(!selected)throw Error('RECONCILIATION_SOURCE_SUPERSEDED');
 const ownIds=store.db.prepare("SELECT json_extract(receipt,'$.message_id') id FROM commands WHERE scope=? AND status='succeeded' AND receipt IS NOT NULL").all(scope).map(r=>r.id).filter(Boolean);
 state.conversation_observation=observeConversation(history,{identity,taskId:state.task_id,since:Date.now()-24*3600000,now:Date.now(),ownIds,limit:100,orderId:facts.order_id});
 state.delivery_order_context={task_id:state.task_id,order_id:facts.order_id,identity,observation_only:true};
 state.after_sale_context={...(state.after_sale_context||{}),task_id:state.task_id,order_id:facts.order_id,transactions_authorized:false,reconciled_at:new Date().toISOString()};
 state.order_observation_version=(state.order_observation_version??0)+(orderObservationSignature(state)!==priorSignature?1:0);
 store.db.exec('BEGIN IMMEDIATE');
 try{
  if(store.db.prepare("SELECT 1 FROM events WHERE scope=? AND status IN ('pending','running','payment_waiting') LIMIT 1").get(scope))throw Error('RECONCILIATION_ACTIVE_EVENT');
  const changed=store.db.prepare('UPDATE sessions SET state=? WHERE scope=? AND state=?').run(JSON.stringify(state),scope,expected_state);
  if(changed.changes)store.invalidateSession(scope);
  if(changed.changes!==1)throw Error('RECONCILIATION_STATE_CHANGED');
  store.db.prepare('INSERT INTO order_facts VALUES(?,?,?) ON CONFLICT(scope,order_id) DO UPDATE SET body=excluded.body').run(scope,facts.order_id,JSON.stringify(facts));
  store.trace(scope,scope+':'+source_message_id,{type:'operator_order_context_reconciled',order_id:facts.order_id,platform_status:facts.status,transactions_authorized:false});
  store.dirty(scope);store.db.exec('COMMIT');
 }catch(error){store.db.exec('ROLLBACK');throw error;}
 return {order_id:facts.order_id,status:facts.status,history_messages:state.conversation_observation.messages.length,transactions_authorized:false};
}
