import {scopeKey,checkIdentity} from './store.mjs';

export function ensureTerminalOrders(store){
 store.db.exec(`CREATE TABLE IF NOT EXISTS terminal_order_events(scope TEXT NOT NULL,order_id TEXT NOT NULL,identity TEXT NOT NULL,status INTEGER NOT NULL,event_id TEXT NOT NULL,source TEXT NOT NULL,observed_at TEXT NOT NULL,PRIMARY KEY(scope,order_id));
 CREATE TABLE IF NOT EXISTS fulfillment_holds(scope TEXT NOT NULL,order_id TEXT NOT NULL,reason TEXT NOT NULL,event_id TEXT NOT NULL,active INTEGER NOT NULL,PRIMARY KEY(scope,order_id));`);
}
export function terminalRecord(store,identity,orderId){
 const scope=scopeKey(identity),r=store.db.prepare('SELECT * FROM terminal_order_events WHERE scope=? AND order_id=?').get(scope,orderId);
 return r&&JSON.stringify(JSON.parse(r.identity))===JSON.stringify(identity)?r:null;
}
export function recordTerminal(store,identity,orderId,{status=6,event_id,source,observed_at=new Date().toISOString()}){
 checkIdentity(identity);
 if(![5,6].includes(status)||!event_id||!['signed_order_event','verified_close_card','verified_order_read','operator_closed_order'].includes(source)
  ||!(identity.platform==='pinduoduo'?/^\d{6}-\d{15}$/:/^\d{1,64}$/).test(orderId))throw Error('TERMINAL_ORDER_EVIDENCE_REQUIRED');
 const scope=scopeKey(identity);
 const existing=terminalRecord(store,identity,orderId),current=store.session(scope)?.state;
 if(existing&&store.db.prepare('SELECT 1 FROM fulfillment_holds WHERE scope=? AND order_id=? AND active=1').get(scope,orderId)
  &&(current?.bound_order?.order_id!==orderId||[5,6].includes(current.bound_order.status)&&!current.confirmation&&!current.confirmed_purchase))return existing;
 store.db.exec('SAVEPOINT terminal_context');
 try{
 store.db.prepare('INSERT OR IGNORE INTO terminal_order_events VALUES(?,?,?,?,?,?,?)').run(scope,orderId,JSON.stringify(identity),status,event_id,source,observed_at);
 store.db.prepare("INSERT INTO fulfillment_holds VALUES(?,?,?,?,1) ON CONFLICT(scope,order_id) DO UPDATE SET reason=excluded.reason,event_id=excluded.event_id,active=1").run(scope,orderId,'PLATFORM_ORDER_CLOSED',event_id);
 const savedFacts=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,orderId);
 if(savedFacts)store.db.prepare('UPDATE order_facts SET body=? WHERE scope=? AND order_id=?').run(JSON.stringify(terminalFacts(store,identity,JSON.parse(savedFacts.body))),scope,orderId);
 const session=store.session(scope),state=session?.state;
 if(state?.bound_order?.order_id===orderId){
  state.bound_order=terminalFacts(store,identity,state.bound_order);
  state.confirmation=null;state.confirmed_purchase=null;
  state.order_terminal_notice={order_id:orderId,status,source,event_id};
  if(state.related_orders)state.related_orders=state.related_orders.map(f=>f.order_id===orderId?terminalFacts(store,identity,f):f);
  if(state.order_records)state.order_records=state.order_records.map(r=>r.order_id===orderId?{...r,stage:status===5?'REFUNDED':'CLOSED',facts:r.facts?terminalFacts(store,identity,r.facts):r.facts}:r);
  store.save(scope,state);
 }
 store.db.exec('RELEASE terminal_context');
 }catch(error){store.db.exec('ROLLBACK TO terminal_context');store.db.exec('RELEASE terminal_context');throw error;}
 return terminalRecord(store,identity,orderId);
}
export function terminalFacts(store,identity,facts){
 const r=facts?.order_id?terminalRecord(store,identity,facts.order_id):null;
 if(!r)return facts;
 return {...facts,status:r.status,status_text:r.status===5?'已退款':'交易关闭',unpaid:false,paid:false,after_sale_pending:true,
  terminal_evidence:{event_id:r.event_id,source:r.source,observed_at:r.observed_at}};
}
export function verifiedCloseNotice(state,message){
 const h=state.conversation_observation;
 if(h?.status!=='verified'||h.task_id!==state.task_id)return null;
 return h.messages.find(m=>m.message_id===message.id&&m.type==='other'&&m.direction==='inbound'&&['未付款，买家关闭了订单','超时未付款，系统关闭了订单'].includes(m.text))||null;
}
export function observeCloseCard(store,identity,state,message){
 const history=state.conversation_observation,bound=state.bound_order;
 if(identity.platform!=='xianyu'||history?.status!=='verified'||history.complete!==true||history.task_id!==state.task_id||!bound?.buyer_verified
  ||!['platform','tenant_id','shop_id','buyer_id','chat_id'].every(k=>bound.identity?.[k]===identity[k]))return false;
 const card=verifiedCloseNotice(state,message);
 if(card?.text==='超时未付款，系统关闭了订单'){
  const saved=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scopeKey(identity),bound.order_id);
  const views=[bound,...(state.related_orders||[]).filter(f=>f.order_id===bound.order_id),...(state.order_records||[]).filter(r=>r.order_id===bound.order_id&&r.facts).map(r=>r.facts),...(saved?[JSON.parse(saved.body)]:[])];
  if(bound.status!==1||views.some(f=>![1,6].includes(f.status)||f.paid===true||['paid_at','payTime','paidAt','payment_evidence_id'].some(k=>f[k])))return false;
 }
 const association=history.order_associations,orders=new Set(association?.order_ids||[]);
 if(!card||card.order_id&&card.order_id!==bound.order_id||!card.order_id&&(association?.complete!==true||orders.size!==1||!orders.has(bound.order_id)))return false;
 store.save(scopeKey(identity),state);
 recordTerminal(store,identity,bound.order_id,{event_id:card.message_id,source:'verified_close_card',observed_at:card.sent_at});
 return true;
}
