// Scheduling advice only: never authorizes, claims, retries or changes an order.
export function pollHint(store,{scopes=null}={}){
 const filter=scopes===null?"json_extract(s.identity,'$.platform')='xianyu'":'s.scope IN (SELECT value FROM json_each(?))';
 const args=scopes===null?[]:[JSON.stringify(scopes)];
 const noticeTable=store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_notice_enrollment'").get();
 const awaitingNotice=noticeTable?"r.state IN ('DELIVERED','DELIVERY_REVIEW') AND json_extract(r.result,'$.pickup_link') IS NOT NULL AND EXISTS(SELECT 1 FROM lp_notice_enrollment n WHERE n.job_id=r.id) AND NOT EXISTS(SELECT 1 FROM commands c WHERE c.id='lp-ready:'||r.id)":'0';
 const checks=[
  ['events',"r.status IN ('pending','running','processing','payment_waiting')"],
  ['commands',"r.status='running' OR (r.status='pending' AND NOT EXISTS(SELECT 1 FROM commands p WHERE p.event_id=r.event_id AND p.rowid<r.rowid AND ((p.status='failed' AND p.type IN ('text','reprice')) OR (p.status='unknown' AND p.type='reprice'))))"],
  ['lp_fulfillments',"r.state IN ('QUEUED','SUBMITTING','TICKETING','TICKETED') OR (r.state='UNKNOWN' AND r.native_result IS NOT NULL) OR ("+awaitingNotice+") OR (r.state='PAUSED' AND r.error IN ('LP_PAYMENT_OR_CONTRACT_UNVERIFIED','LP_PAYMENT_RECHECK_REQUIRED','LP_REQUOTE_REQUIRED') AND r.attempted_at IS NULL AND r.supplier_order_no IS NULL AND r.native_result IS NULL)"],
  ['taobao_trade_commands',"r.status IN ('pending','running')"],
  ['taobao_paid_orders',"r.queue_state IN ('pending','starting')"],
  ['taobao_order_refresh_requests',"r.status='pending'"],
 ];
 for(const [table,condition] of checks){
  if(!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))continue;
  if(store.db.prepare(`SELECT 1 FROM ${table} r JOIN sessions s ON s.scope=r.scope WHERE (${condition}) AND ${filter} LIMIT 1`).get(...args))return {poll_after_ms:500};
 }
 return {poll_after_ms:5000};
}
