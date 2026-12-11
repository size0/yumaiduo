import {PaymentNoticeOutbox} from './payment-outbox.mjs';
import {readOfficialOrder} from './order-event.mjs';
import {xianyuShopAllowed} from './xianyu-shops.mjs';
// Independent read-only lane; never owns, pays, reprices, sends or ships orders.
export function createManualOrderSync({cfg,env,request,now=Date.now}){
 let box,busy=false,discoveryBusy=false,shopRefreshAt=0,shops=[];
 const outbox=()=>{if(!box){box=new PaymentNoticeOutbox(env.CUSTOMER_AGENT_MANUAL_ORDER_DB||'/var/lib/ticket-agent/customer-agent-manual-orders.sqlite');box.db.exec('CREATE TABLE IF NOT EXISTS manual_index_cursor(shop TEXT PRIMARY KEY,page INTEGER NOT NULL,end_at INTEGER,total INTEGER,next_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS manual_order_read_schedule(shop TEXT NOT NULL,order_id TEXT NOT NULL,next_at INTEGER NOT NULL,attempts INTEGER NOT NULL,PRIMARY KEY(shop,order_id));');}return box;};
 function indexPending(shop,order){return outbox().db.prepare("SELECT 1 FROM payment_events WHERE status='pending' AND id LIKE 'index:%' AND json_extract(body,'$.shop_id')=? AND json_extract(body,'$.order_id')=? LIMIT 1").get(shop,order);}
 function coalesce(job,maxRow){outbox().db.prepare("UPDATE payment_events SET status='coalesced' WHERE status='pending' AND id LIKE 'index:%' AND id<>? AND rowid<=? AND json_extract(body,'$.shop_id')=? AND json_extract(body,'$.order_id')=?").run(job.event_id,maxRow,job.shop_id,job.order_id);}
 function postpone(job,error){
  const db=outbox().db,previous=db.prepare('SELECT attempts FROM payment_event_retry WHERE id=?').get(job.event_id),attempts=(previous?.attempts||0)+1;
  const history=job.event_id.startsWith('index:'),delay=Math.max(history?Math.min(21600000,600000*2**Math.min(attempts-1,6)):attempts>=10?Math.min(21600000,600000*2**Math.min(attempts-10,6)):Math.min(60000,2500*2**Math.min(attempts-1,5)),Math.min(3600000,Math.max(0,error?.retryAfterMs||0)));
  db.prepare('INSERT INTO payment_event_retry VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET next_at=excluded.next_at,attempts=excluded.attempts').run(job.event_id,now()+delay,attempts);
  if(history)db.prepare('INSERT INTO manual_order_read_schedule VALUES(?,?,?,?) ON CONFLICT(shop,order_id) DO UPDATE SET next_at=excluded.next_at,attempts=excluded.attempts').run(job.shop_id,job.order_id,now()+delay,attempts);
 }
 const allowed=shop=>xianyuShopAllowed({platform:'xianyu',tenant_id:env.YUMAIDUO_TENANT_ID,shop_id:shop});
 function enqueue(event){
  const p=event?.payload,shop=String(p?.accountUnb||''),order=p?.orderId;
  if(String(event?.tenantId)!==env.YUMAIDUO_TENANT_ID||!allowed(shop)||!/^\d{1,64}$/.test(order||'')||typeof event.id!=='string'||!event.id||event.id.length>200)return;
  if(!event.event?.startsWith('order.')&&event.event!=='im.message.received')return;
  outbox().put({event_id:'manual:'+event.id,shop_id:shop,order_id:order,after_sale_pending:event.event.startsWith('order.refund.')});
 }
 async function discover(){
  if(typeof cfg.client.orders?.listRates!=='function')return;
  if(now()>=shopRefreshAt){const rows=await cfg.client.shops.list();if(!Array.isArray(rows))throw Error('MANUAL_SHOPS_INVALID');shops=rows.filter(s=>s.enabled===true&&allowed(s.unb)).map(s=>s.unb);shopRefreshAt=now()+600000;for(const shop of shops)outbox().db.prepare('INSERT OR IGNORE INTO manual_index_cursor VALUES(?,1,NULL,NULL,0)').run(shop);}
  const cursor=outbox().db.prepare('SELECT * FROM manual_index_cursor WHERE next_at<=? ORDER BY next_at,shop').all(now()).find(c=>shops.includes(c.shop));if(!cursor)return;
  const {shop,page}=cursor,end=cursor.end_at||now(),start=end-7*86400000;
  try{
   const result=await cfg.client.orders.listRates({accountUnb:shop,startTime:start,endTime:end,page,pageSize:100,sync:false});
   if(!result||!Array.isArray(result.items)||!Number.isSafeInteger(result.total)||result.total<0||result.items.length>100||result.page!==page||result.pageSize!==100||cursor.total!==null&&cursor.total!==result.total)throw Error('MANUAL_ORDER_INDEX_INVALID');
   for(const row of result.items){if(row.accountUnb!==shop||!/^\d{1,64}$/.test(row.orderId||''))throw Error('MANUAL_ORDER_INDEX_SCOPE_INVALID');if(!indexPending(shop,row.orderId))outbox().put({event_id:`index:${Math.floor(end/600000)}:${shop}:${row.orderId}`,shop_id:shop,order_id:row.orderId,after_sale_pending:false});}
   const done=page*100>=result.total;if(!done&&!result.items.length)throw Error('MANUAL_ORDER_INDEX_INCOMPLETE');
   outbox().db.prepare('UPDATE manual_index_cursor SET page=?,end_at=?,total=?,next_at=? WHERE shop=?').run(done?1:page+1,done?null:end,done?null:result.total,now()+(done?600000:2000),shop);
  }catch(error){outbox().db.prepare('UPDATE manual_index_cursor SET page=1,end_at=NULL,total=NULL,next_at=? WHERE shop=?').run(now()+60000,shop);throw error;}
 }
 async function poll(){
  if(busy||env.CUSTOMER_AGENT_ENABLED!=='true'||cfg.mode!=='live'||!cfg.client)return;busy=true;
  try{
   if(!discoveryBusy){discoveryBusy=true;void discover().catch(()=>{if(now()>=shopRefreshAt)shopRefreshAt=now()+60000;console.error('manual order discovery deferred');}).finally(()=>{discoveryBusy=false;});}
   const next=outbox().db.prepare("SELECT e.body,e.rowid AS queue_row FROM payment_events e LEFT JOIN payment_event_retry r ON r.id=e.id LEFT JOIN manual_order_read_schedule s ON s.shop=json_extract(e.body,'$.shop_id') AND s.order_id=json_extract(e.body,'$.order_id') WHERE e.status='pending' AND coalesce(r.next_at,0)<=? AND (e.id LIKE 'manual:%' OR coalesce(s.next_at,0)<=?) ORDER BY CASE WHEN e.id LIKE 'manual:%' THEN 0 ELSE 1 END,e.rowid LIMIT 1").get(now(),now());
   const job=next&&JSON.parse(next.body);if(!job)return;
   const maxRow=outbox().db.prepare('SELECT max(rowid) AS value FROM payment_events').get().value;
   if(job.event_id.startsWith('index:'))coalesce(job,maxRow);
   try{
    const facts=await readOfficialOrder({tenant_id:env.YUMAIDUO_TENANT_ID,account_unb:job.shop_id,order_id:job.order_id},cfg.client,env.YUMAIDUO_TENANT_ID,true);
    const result=await request('/internal/agent/manual-order-observation',{shop_id:job.shop_id,order_id:job.order_id,facts,after_sale_pending:job.after_sale_pending});
    if(result.accepted===true&&result.transactions_authorized===false){outbox().accepted(job.event_id);coalesce(job,maxRow);const delay=job.event_id.startsWith('index:')&&[3,4,5,6].includes(facts.orderStatus)?86400000:900000;outbox().db.prepare('INSERT INTO manual_order_read_schedule VALUES(?,?,?,0) ON CONFLICT(shop,order_id) DO UPDATE SET next_at=excluded.next_at,attempts=0').run(job.shop_id,job.order_id,now()+delay);}else postpone(job);
   }catch(error){postpone(job,error);}
  }finally{busy=false;}
 }
 return {enqueue,poll:()=>cfg.client?.apiReadPolicy?cfg.client.apiReadPolicy.run('history',poll):poll(),close(){if(busy||discoveryBusy)throw Error('MANUAL_ORDER_READER_BUSY');box?.db.close();box=undefined;}};
}
