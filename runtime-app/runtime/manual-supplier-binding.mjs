// Operator-only reconciliation of an existing, already-shipped procurement.
// No supplier create, payment, platform shipping or Agent tool is exposed here.
import {createHash} from 'node:crypto';
import {scopeKey} from './store.mjs';
import {pddFacts} from './channel-paid-orders.mjs';
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const need=(ok,code)=>{if(!ok)throw Error(code);};
const exists=(db,t)=>!!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function ensureManualBindings(db){
 db.exec(`CREATE TABLE IF NOT EXISTS manual_supplier_bindings(
  binding_id TEXT PRIMARY KEY,order_key TEXT NOT NULL UNIQUE,scope TEXT NOT NULL,
  platform_order_id TEXT NOT NULL,supplier_order_id TEXT NOT NULL UNIQUE,body TEXT NOT NULL,
  delivery_state TEXT NOT NULL,image_sha256 TEXT,pdd_image_url TEXT,delivery_receipt TEXT,
  message_id TEXT,created INTEGER NOT NULL,updated INTEGER NOT NULL);`);
}
function mark(db,scope){db.prepare('INSERT INTO ledger_sync(scope,generation) VALUES(?,1) ON CONFLICT(scope) DO UPDATE SET generation=generation+1,next_attempt=0').run(scope);}
export function bindManualSupplier(db,input,now=Date.now()){
 const {identity,platform_order:raw,supplier,source_offer_id}=input,scope=scopeKey(identity),f=pddFacts(raw,{allowMissingQuote:true});
 need(identity.platform==='pinduoduo'&&identity.tenant_id==='107'&&f.shop_id===identity.shop_id&&f.buyer_id===identity.buyer_id,'MANUAL_LINK_IDENTITY');
 need(f.paid&&f.shipped&&!f.after_sale_pending&&f.amount_cents===input.actual_paid_cents,'MANUAL_LINK_FRESH_SHIPPED_PAYMENT');
 for(const at of [input.platform_observed_at,input.supplier_observed_at])need(Number.isFinite(Date.parse(at))&&Date.parse(at)<=now+2000&&now-Date.parse(at)<30000,'MANUAL_LINK_STALE_PROOF');
 need(input.authorization?.kind==='EXPLICIT_OPERATOR_REQUEST'&&/^[a-f0-9]{64}$/.test(input.authorization.request_sha256),'MANUAL_LINK_AUTHORIZATION');
 const session=db.prepare('SELECT identity FROM sessions WHERE scope=?').get(scope);
 need(session&&same(JSON.parse(session.identity),identity),'MANUAL_LINK_SESSION');
 const saved=db.prepare('SELECT body FROM offer_archive WHERE scope=? AND offer_id=?').get(scope,source_offer_id),offer=saved&&JSON.parse(saved.body);
 const actual=supplier.actual_seats?.length?supplier.actual_seats:supplier.seats?.map(s=>s.seatNo);
 const option=offer?.options?.find(o=>Array.isArray(actual)&&same([...o.names].sort(),[...actual].sort()));
 need(offer?.purchase_product?.goods_id===f.goods_id&&offer?.purchase_product?.sku_id===f.sku_id,'MANUAL_LINK_EXACT_PRODUCT');
 need(offer?.provider==='liangpiao'&&option&&supplier.seat_count===option.quantity&&String(supplier.show_id)===String(offer.showtime_id)&&Date.parse(supplier.start_time)===offer.show?.start_time_ms,'MANUAL_LINK_EXACT_DEMAND');
 need(/^LP[A-Za-z0-9]+$/.test(supplier.order_no)&&typeof supplier.out_order_no==='string'&&supplier.out_order_no&&['TICKETED','SETTLED'].includes(supplier.status),'MANUAL_LINK_ISSUED_SUPPLIER');
 need(supplier.raw?.orderNo===supplier.order_no&&supplier.raw?.outOrderNo===supplier.out_order_no&&String(supplier.raw?.showId)===String(supplier.show_id),'MANUAL_LINK_SUPPLIER_PROOF');
 need(Array.isArray(supplier.tickets)&&supplier.tickets.length>0&&supplier.tickets.every(t=>{try{const u=new URL(t.ticketImage);return u.protocol==='https:'&&['image.quanma51.com','img.yinghuasuan.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&!u.hash;}catch{return false;}}),'MANUAL_LINK_ORIGINAL_IMAGES');
 const history=input.chat_evidence;
 need(history?.shop_id===identity.shop_id&&history.buyer_id===identity.buyer_id&&Array.isArray(history.messages),'MANUAL_LINK_CHAT_SCOPE');
 need(history.messages.some(m=>m.from?.role==='user'&&String(m.from.uid)===identity.buyer_id&&String(m.content).includes(f.order_id)),'MANUAL_LINK_BUYER_ORDER_REFERENCE');
 need(history.messages.some(m=>m.from?.role==='mall_cs'&&m.to?.role==='user'&&String(m.to.uid)===identity.buyer_id&&String(m.content).trim()===supplier.pickup_url),'MANUAL_LINK_SUPPLIER_LINK_REFERENCE');
 const key=hash([identity.platform,identity.tenant_id,identity.shop_id,f.order_id]),id='manual-lp:'+key;
 ensureManualBindings(db);
 db.exec('BEGIN IMMEDIATE');try{
  const old=db.prepare('SELECT * FROM manual_supplier_bindings WHERE order_key=? OR supplier_order_id=?').all(key,supplier.order_no);
  if(old.length){const prior=JSON.parse(old[0].body);need(old.length===1&&old[0].binding_id===id&&old[0].scope===scope&&old[0].supplier_order_id===supplier.order_no&&prior.actual_paid_cents===f.amount_cents&&prior.source_offer_id===source_offer_id&&prior.supplier.out_order_no===supplier.out_order_no&&prior.supplier.show_id===supplier.show_id&&same(prior.supplier.actual_seats,supplier.actual_seats),'MANUAL_LINK_CONFLICT');db.exec('COMMIT');return {binding_id:id,existing:true,delivery_state:old[0].delivery_state};}
  if(exists(db,'lp_fulfillments'))need(!db.prepare('SELECT 1 FROM lp_fulfillments WHERE order_key=? OR supplier_order_no=?').get(key,supplier.order_no),'MANUAL_LINK_AUTOMATIC_JOB_EXISTS');
  need(!db.prepare('SELECT 1 FROM order_links WHERE scope=? AND order_id=?').get(scope,f.order_id),'MANUAL_LINK_EXISTING_ORDER_OWNER');
  const body={...input,source:'MANUAL_EXISTING_SUPPLIER',fulfillment_authorized:false,linked_at:new Date(now).toISOString(),platform_order_id:f.order_id,supplier_order_id:supplier.order_no};
  db.prepare("INSERT INTO manual_supplier_bindings VALUES(?,?,?,?,?,?, 'UNSENT',NULL,NULL,NULL,NULL,?,?)").run(id,key,scope,f.order_id,supplier.order_no,JSON.stringify(body),now,now);
  db.prepare('INSERT INTO order_links VALUES(?,?,?)').run(scope,f.order_id,id);
  mark(db,scope);db.exec('COMMIT');return {binding_id:id,existing:false,delivery_state:'UNSENT'};
 }catch(error){db.exec('ROLLBACK');throw error;}
}
export function manualSupplierOrders(store,scope,orderId){
 if(!exists(store.db,'manual_supplier_bindings'))return [];
 const rows=orderId===undefined
  ? store.db.prepare('SELECT * FROM manual_supplier_bindings WHERE scope=? ORDER BY created').all(scope)
  : store.db.prepare('SELECT * FROM manual_supplier_bindings WHERE scope=? AND platform_order_id=? ORDER BY created').all(scope,orderId);
 return rows.map(row=>{
  const b=JSON.parse(row.body),f=pddFacts(b.platform_order,{allowMissingQuote:true});
  let facts={identity:b.identity,order_id:f.order_id,buyer_verified:true,paid:f.paid,status:f.shipped?3:2,amount_cents:f.amount_cents,paid_at:new Date(f.paidAt).toISOString(),observed_at:b.platform_observed_at,after_sale_pending:f.after_sale_pending};
  const latest=store.db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(scope,row.platform_order_id);
  if(latest){const value=JSON.parse(latest.body);need(same(value.identity,b.identity)&&value.order_id===row.platform_order_id,'MANUAL_LINK_LATEST_IDENTITY');if(Date.parse(value.observed_at)>=Date.parse(facts.observed_at))facts=value;}
  if(exists(store.db,'order_after_sale')&&store.db.prepare('SELECT 1 FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(scope,row.platform_order_id))facts={...facts,after_sale_pending:true};
  return {order_id:row.platform_order_id,offer:null,option:null,operation:null,facts,
   manual_supplier_binding:{...b,binding_id:row.binding_id,delivery_state:row.delivery_state,image_sha256:row.image_sha256,pdd_image_url:row.pdd_image_url,message_id:row.message_id,delivery_receipt:row.delivery_receipt?JSON.parse(row.delivery_receipt):null}};
 });
}
export function claimManualImage(db,id,imageHash,pddImageUrl,proof,now=Date.now()){
 need(/^[a-f0-9]{64}$/.test(imageHash),'MANUAL_IMAGE_HASH');
 const u=new URL(pddImageUrl);need(u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&['pddpic.com','pddugc.com','pinduoduo.com','yangkeduo.com'].some(h=>u.hostname===h||u.hostname.endsWith('.'+h)),'MANUAL_IMAGE_UPLOAD_ORIGIN');
 db.exec('BEGIN IMMEDIATE');try{
 const row=db.prepare('SELECT * FROM manual_supplier_bindings WHERE binding_id=?').get(id);need(row,'MANUAL_LINK_REQUIRED');
 const body=JSON.parse(row.body),f=pddFacts(proof?.platform_order,{allowMissingQuote:true});
 need(f.order_id===row.platform_order_id&&f.buyer_id===body.identity.buyer_id&&f.shop_id===body.identity.shop_id&&f.paid&&f.shipped&&!f.after_sale_pending&&f.amount_cents===body.actual_paid_cents,'MANUAL_IMAGE_CURRENT_PAYMENT');
 need(Number.isFinite(Date.parse(proof.observed_at))&&0<=now-Date.parse(proof.observed_at)&&now-Date.parse(proof.observed_at)<30000,'MANUAL_IMAGE_FRESH_PROOF');
 need(proof.supplier_order_id===row.supplier_order_id&&['TICKETED','SETTLED'].includes(proof.supplier_status)&&same(proof.ticket_images,body.supplier.tickets.map(t=>t.ticketImage)),'MANUAL_IMAGE_SUPPLIER_PROOF');
 if(exists(db,'order_after_sale'))need(!db.prepare('SELECT 1 FROM order_after_sale WHERE scope=? AND order_id=? AND active=1').get(row.scope,row.platform_order_id),'MANUAL_IMAGE_AFTER_SALE');
 const latest=db.prepare('SELECT body FROM order_facts WHERE scope=? AND order_id=?').get(row.scope,row.platform_order_id);
 if(latest){const value=JSON.parse(latest.body);need(scopeKey(value.identity)===row.scope&&value.order_id===row.platform_order_id,'MANUAL_IMAGE_LATEST_IDENTITY');
  if(Date.parse(value.observed_at)>=Date.parse(proof.observed_at)||value.after_sale_pending||[5,6].includes(value.status))need(value.paid===true&&[2,3,4].includes(value.status)&&!value.after_sale_pending&&value.amount_cents===body.actual_paid_cents,'MANUAL_IMAGE_LATEST_PAYMENT');
 }
 const changed=db.prepare("UPDATE manual_supplier_bindings SET delivery_state='SENDING',image_sha256=?,pdd_image_url=?,updated=? WHERE binding_id=? AND delivery_state='UNSENT'").run(imageHash,pddImageUrl,now,id);
 if(changed.changes)mark(db,row.scope);db.exec('COMMIT');return changed.changes===1;
 }catch(error){db.exec('ROLLBACK');throw error;}
}
export function finishManualImage(db,id,imageHash,receipt,now=Date.now()){
 need(['confirmed','uncertain','rejected','deferred'].includes(receipt?.status),'MANUAL_IMAGE_RECEIPT');
 if(receipt.status==='confirmed')need(typeof receipt.messageId==='string'&&/^\d+$/.test(receipt.messageId),'MANUAL_IMAGE_ACK_REQUIRED');
 const row=db.prepare('SELECT * FROM manual_supplier_bindings WHERE binding_id=?').get(id);need(row,'MANUAL_LINK_REQUIRED');
 need(same(receipt.target_identity,JSON.parse(row.body).identity)&&receipt.image_sha256===imageHash,'MANUAL_IMAGE_RECEIPT_IDENTITY');
 if(receipt.status==='confirmed')need(receipt.outbound?.sha256===createHash('sha256').update(row.pdd_image_url).digest('hex')&&receipt.outbound.length===row.pdd_image_url.length,'MANUAL_IMAGE_WIRE_ACK_REQUIRED');
 const state=receipt.status==='confirmed'?'CONFIRMED':receipt.status==='uncertain'?'UNKNOWN':'FAILED';
 const changed=db.prepare("UPDATE manual_supplier_bindings SET delivery_state=?,message_id=?,delivery_receipt=?,updated=? WHERE binding_id=? AND image_sha256=? AND delivery_state='SENDING'").run(state,receipt.messageId||null,JSON.stringify(receipt),now,id,imageHash);
 need(changed.changes===1,'MANUAL_IMAGE_RECEIPT_CONFLICT');mark(db,row.scope);return {state,message_id:receipt.messageId||null};
}
