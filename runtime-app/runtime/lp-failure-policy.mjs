// Only an authoritative poll of an existing supplier order can establish failure.
export const LP_FAILURE_TEXT='这次未能出票，请在订单中申请退款，客服会在您申请后2小时内为您退款。';
// Supplier refund is distinct from buyer/platform refund. The caller still
// requires an unshipped, paid marketplace order without any refund/after-sale.
export const LP_FAILURE_CODES=['LP_SUPPLIER_FAILED','LP_SUPPLIER_REJECTED','LP_SUPPLIER_CANCELLED','LP_SUPPLIER_REFUNDING','LP_SUPPLIER_REFUNDED'];
export const explicitLpFailure=value=>value?.status==='closed'&&LP_FAILURE_CODES.includes(value.code);

// A terminal refund guide is independent of an earlier failed text/image for
// this same paid order. Never bypass running/pending sends or financial writes.
export const lpFailurePredecessorException=` AND NOT coalesce(
 c.type='text' AND json_extract(c.body,'$.notice_kind')='lp_failed'
 AND c.id='lp-failed:'||json_extract(c.body,'$.lp_job_id')
 AND p.scope=c.scope AND p.type IN ('text','image') AND p.status IN ('failed','unknown','cancelled')
 AND json_extract(p.body,'$.order_id')=json_extract(c.body,'$.order_id')
 AND EXISTS(SELECT 1 FROM lp_fulfillments f JOIN lp_failure_notices n ON n.job_id=f.id
 WHERE f.id=json_extract(c.body,'$.lp_job_id') AND f.scope=c.scope
 AND f.platform_order_id=json_extract(c.body,'$.order_id') AND f.state='FAILED'
 AND f.supplier_order_no IS NOT NULL AND f.attempted_at IS NOT NULL
 AND n.status='QUEUED' AND json_extract(f.result,'$.status')='closed'
 AND json_extract(f.result,'$.code') IN ('LP_SUPPLIER_FAILED','LP_SUPPLIER_REJECTED','LP_SUPPLIER_CANCELLED','LP_SUPPLIER_REFUNDING','LP_SUPPLIER_REFUNDED')),0)`;
