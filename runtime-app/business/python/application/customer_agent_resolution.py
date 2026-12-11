"""Narrow native exception for ticket rendering after verified refund refusal.

This grants no supplier procurement or platform decision authority and never
removes any refund hold. It only renders a frozen, genuinely issued ticket.
"""
import hashlib
import json

from .customer_agent_fulfillment import _now, _millis


def _hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':')).encode()).hexdigest()


def verify_force_render(db, identity, job, contract, resolution_id):
    from .customer_agent_settings import read_config
    from .xianyu_reception import allowed_buyers, supported_identity
    row = db.execute('SELECT * FROM order_resolution_jobs WHERE id=? AND scope=?',
                     (resolution_id, job['scope'])).fetchone()
    if not row:
        raise ValueError('FORCE_DELIVERY_PERMISSION_REQUIRED')
    row = dict(row)
    cfg = read_config(identity)['values']
    current_policy = {'ship': cfg['features']['order_ship'], 'refund': cfg['features']['order_refund']}
    reception = cfg['features']['channel_reception']
    buyers = allowed_buyers(reception)
    session = db.execute('SELECT human FROM sessions WHERE scope=?', (job['scope'],)).fetchone()
    if (not supported_identity(identity) or not session or session[0]
            or not cfg['reception']['enabled'] or not reception['enabled']
            or not ('*' in buyers or identity['buyer_id'] in buyers)
            or cfg['features']['order_ship']['force_ship'] is not True
            or row['phase'] != 'REFUSED' or row['enabled'] != 1
            or json.loads(row['identity']) != identity or row['job_id'] != job['id']
            or row['operation_id'] != job['operation_id']
            or row['order_id'] != job['platform_order_id'] or row['amount_cents'] != contract['total_sell_cents']
            or row['id'] != 'resolution:' + _hash([job['scope'], row['refund_order_id']])
            or row['policy_hash'] != _hash(json.loads(row['policy']))
            or row['policy_hash'] != _hash(current_policy)):
        raise ValueError('FORCE_DELIVERY_NOT_AUTHORIZED')
    purchase = db.execute("SELECT body FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract')",
                          (row['operation_id'], row['scope'])).fetchone()
    if not purchase or row['source_hash'] != _hash([row['operation_id'], json.loads(purchase['body'])]):
        raise ValueError('FORCE_FROZEN_ORDER_CHANGED')
    original = db.execute('SELECT * FROM platform_order_events WHERE id=? AND scope=?',
                          (row['event_id'], row['scope'])).fetchone()
    hold = db.execute('SELECT * FROM order_after_sale WHERE scope=? AND order_id=? AND active=1',
                      (row['scope'], row['order_id'])).fetchone()
    latest = db.execute('SELECT * FROM platform_order_events WHERE id=? AND scope=?',
                        (hold['event_id'], row['scope'])).fetchone() if hold else None
    if (not original or original['event_type'] != 'order.refund.applied'
            or original['digest'] != row['event_digest']
            or row['event_digest'] != _hash(['order.refund.applied', row['order_id'], row['refund_order_id']])
            or not latest or hold['refund_order_id'] != row['refund_order_id']
            or latest['event_type'] not in ('order.refund.applied', 'order.refund.refused')
            or latest['digest'] != _hash([latest['event_type'], row['order_id'], row['refund_order_id']])
            or (latest['event_type'] == 'order.refund.applied' and hold['event_id'] != row['event_id'])):
        raise ValueError('FORCE_REFUND_SOURCE_CHANGED')
    decision = db.execute("SELECT * FROM commands WHERE id=? AND scope=? AND type='refund_refuse'",
                          (row['command_id'], row['scope'])).fetchone()
    if not decision or decision['status'] not in ('succeeded', 'unknown'):
        raise ValueError('FORCE_REFUSAL_NOT_OBSERVED')
    body = json.loads(decision['body'])
    if (body.get('identity') != identity or body.get('resolution_id') != row['id']
            or body.get('order_id') != row['order_id'] or body.get('refund_order_id') != row['refund_order_id']
            or body.get('expected_amount_cents') != row['amount_cents']):
        raise ValueError('FORCE_REFUSAL_BINDING_MISMATCH')
    order, refund = json.loads(row['order_proof']), json.loads(row['refund_proof'])
    if (order.get('identity') != identity or order.get('order_id') != row['order_id']
            or order.get('buyer_verified') is not True or order.get('status') not in (2, 3, 4)
            or order.get('amount_cents') != row['amount_cents']
            or not 0 <= _now() - _millis(order.get('observed_at', '')) < 30000
            or not 0 <= _now() - _millis(order.get('paid_at', ''))
            or refund.get('refundOrderId') != row['refund_order_id'] or refund.get('orderId') != row['order_id']
            or refund.get('accountUnb') != identity['shop_id'] or refund.get('buyerId') != identity['buyer_id']
            or refund.get('tenantId') != identity['tenant_id'] or refund.get('buyerVerified') is not True
            or refund.get('refundStatus') != 6 or refund.get('applyRefundFee') != str(row['amount_cents'])
            or refund.get('refundFee') not in (None, '0')
            or not 0 <= _now() - _millis(refund.get('observedAt', '')) < 30000):
        raise ValueError('FORCE_FRESH_FACTS_REQUIRED')
    if db.execute("SELECT 1 FROM lp_intercepts WHERE scope=? AND order_id=? AND state IN ('QUEUED','SUBMITTING','UNKNOWN','VERIFYING')",
                  (row['scope'], row['order_id'])).fetchone():
        raise ValueError('FORCE_INTERCEPTION_UNRESOLVED')
    proof = json.loads(row['ticket_proof'])
    if (proof.get('kind') != 'lp' or proof.get('id') != job['id']
            or proof.get('value') != json.loads(job['result'] or '{}')
            or proof.get('value', {}).get('order_no') != job['supplier_order_no']
            or proof.get('value', {}).get('status') != 'ticketed'):
        raise ValueError('FORCE_TICKET_PROOF_REQUIRED')
