"""Private, durable supplier cancellation. Acknowledgement is not cancellation.

This worker has no platform refund API and no supplier create permission.
Unknown writes are reconciled by detail reads, never repeated.
"""
import hashlib
import json
import os
from pathlib import Path
import sqlite3

from .customer_agent_fulfillment import FixedTransport, _load, _now, _millis, _blacklist_policy


def _automatic(db, row):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_refund_intercepts'").fetchone():
        return None
    found = db.execute('SELECT * FROM lp_refund_intercepts WHERE intercept_id=?', (row['id'],)).fetchone()
    return dict(found) if found else None


def _digest(value):
    return hashlib.sha256(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


def _refund_source(db, row, proof):
    source = db.execute('SELECT * FROM platform_order_events WHERE id=? AND scope=?',
                        (row['event_id'], row['scope'])).fetchone()
    decision = db.execute('SELECT * FROM refund_intercept_decisions WHERE event_id=? AND scope=?',
                          (row['event_id'], row['scope'])).fetchone()
    expected = ['order.refund.applied', row['order_id'], proof['refund_order_id']]
    if (not source or source['event_type'] != expected[0] or source['digest'] != _digest(expected)
            or proof['event_id'] != row['event_id'] or proof['event_digest'] != source['digest']
            or row['message_id'] != row['event_id'] or row['keyword'] != ''
            or json.loads(row['request_text']) != expected or not decision or decision['enabled'] != 1):
        raise ValueError('LP_REFUND_SOURCE_UNVERIFIED')


class CancelTransport(FixedTransport):
    paths = ('/api/v1/order/detail', '/api/v1/order/cancel')


def _api():
    from .store import load_credentials
    from integrations.liangpiao.api import LiangPiaoAPI
    from integrations.liangpiao.client import LiangPiaoClient
    credentials = load_credentials() or {}
    if not credentials.get('app_key') or not credentials.get('app_secret'):
        raise ValueError('LP_CREDENTIALS_REQUIRED')
    return LiangPiaoAPI(LiangPiaoClient(credentials['app_key'], credentials['app_secret'],
                                      transport=CancelTransport()))  # Client.call defaults to zero retries.


def _intent(db, identity, intercept_id):
    row = db.execute('SELECT * FROM lp_intercepts WHERE id=?', (intercept_id,)).fetchone()
    if not row:
        raise ValueError('LP_INTERCEPT_NOT_FOUND')
    row = dict(row)
    job, contract = _load(db, identity, row['job_id'])
    expected = 'intercept:' + hashlib.sha256(job['id'].encode()).hexdigest()
    hold = db.execute('SELECT * FROM fulfillment_holds WHERE scope=? AND order_id=? AND active=1',
                      (job['scope'], job['platform_order_id'])).fetchone()
    if (row['id'] != expected or row['scope'] != job['scope']
            or row['order_id'] != job['platform_order_id'] or not hold
            or not job['supplier_order_no'] or job['attempted_at'] is None):
        raise ValueError('LP_INTERCEPT_IDENTITY_MISMATCH')
    proof = _automatic(db, row)
    if proof:
        _refund_source(db, row, proof)
        return row, job, contract
    event = db.execute('SELECT body FROM events WHERE id=? AND scope=?',
                       (row['event_id'], job['scope'])).fetchone()
    source = json.loads(event[0]) if event else {}
    message = source.get('message') or {}
    if (row['id'] != expected or row['scope'] != job['scope']
            or row['order_id'] != job['platform_order_id'] or not hold
            or source.get('identity') != identity or message.get('id') != row['message_id']
            or message.get('text') != row['request_text']
            or not row['keyword'] or row['request_text'].strip() != row['keyword']
            or message.get('kind') or message.get('image_url')
            or (message.get('order_id') and message['order_id'] != row['order_id'])
            or not job['supplier_order_no'] or job['attempted_at'] is None):
        raise ValueError('LP_INTERCEPT_IDENTITY_MISMATCH')
    return row, job, contract


def _policy(db, identity, row):
    from .customer_agent_settings import read_config
    from .xianyu_reception import allowed_buyers, supported_identity
    values = read_config(identity)['values']
    reception = values['features']['channel_reception']
    buyers = allowed_buyers(reception)
    session = db.execute('SELECT human FROM sessions WHERE scope=?', (row['scope'],)).fetchone()
    proof = _automatic(db, row)
    if proof:
        hold = db.execute('SELECT * FROM order_after_sale WHERE scope=? AND order_id=? AND active=1',
                          (row['scope'], row['order_id'])).fetchone()
        later = any(db.execute('SELECT 1 FROM platform_order_events WHERE scope=? AND event_type=? AND digest=?',
                    (row['scope'], kind, _digest([kind, row['order_id'], proof['refund_order_id']]))).fetchone()
                    for kind in ('order.refund.agreed', 'order.refund.closed', 'order.refund.finished',
                                 'order.refund.refused', 'order.refund.exchanged'))
        saved = db.execute('SELECT body FROM order_facts WHERE scope=? AND order_id=?',
                           (row['scope'], row['order_id'])).fetchone()
        facts = json.loads(saved[0]) if saved else {}
        job, contract = _load(db, identity, row['job_id'])
        if (not hold or hold['event_id'] != proof['event_id'] or hold['refund_order_id'] != proof['refund_order_id']
                or later or facts.get('identity') != identity or facts.get('order_id') != row['order_id']
                or facts.get('buyer_verified') is not True or facts.get('status') != 2 or facts.get('paid') is not True
                or facts.get('amount_cents') != contract['total_sell_cents']
                or not 0 <= _now() - _millis(facts.get('observed_at', '')) < 30000
                or not 0 <= _now() - _millis(facts.get('paid_at', ''))
                or values['features']['order_auto_intercept']['enabled'] is not True):
            raise ValueError('LP_REFUND_INTERCEPT_NOT_AUTHORIZED')
    configured = proof is not None or values['features']['order_intercept']['keyword'].strip() == row['keyword']
    if (not supported_identity(identity) or not values['reception']['enabled'] or not reception['enabled']
            or not ('*' in buyers or identity['buyer_id'] in buyers)
            or not session or session[0]
            or not configured):
        raise ValueError('LP_INTERCEPT_NOT_AUTHORIZED')


def _detail(api, job, contract):
    detail = api.ch5_order_detail(job['supplier_order_no'])
    names = [str(s.get('seatNo') or s.get('seatName') or '') if isinstance(s, dict) else str(s)
             for s in detail.seats]
    if (detail.order_no != job['supplier_order_no'] or detail.out_order_no != job['out_no']
            or detail.show_id != str(contract['showtime_id'])
            or detail.seat_count != contract['quantity']
            or sorted(names) != sorted(s['seatNo'] for s in contract['seats'])):
        raise ValueError('LP_INTERCEPT_SUPPLIER_MISMATCH')
    return detail


def _result(detail):
    if detail.status == 'CANCELLED':
        return {'status': 'cancelled', 'supplier_status': detail.status}
    if detail.status in ('SUBMITTING', 'TICKETING'):
        return {'status': 'pending', 'supplier_status': detail.status}
    return {'status': 'review', 'supplier_status': detail.status}


def perform(identity, action, intercept_id, *, api=None):
    if action not in ('cancel', 'poll'):
        raise ValueError('LP_INTERCEPT_ACTION_REJECTED')
    root = Path(os.environ.get('AGENT_DATA_DIR', ''))
    if not root.is_absolute() or not (root / 'agent.sqlite').is_file():
        raise ValueError('LP_RUNTIME_DB_REQUIRED')
    with sqlite3.connect(root / 'agent.sqlite', timeout=5) as db:
        db.row_factory = sqlite3.Row
        row, job, contract = _intent(db, identity, intercept_id)
        supplier = api or _api()
        if action == 'poll':
            return _result(_detail(supplier, job, contract))
        # All policy and ownership checks precede even the read before a write.
        _policy(db, identity, row)
        _blacklist_policy(identity)
        detail = _detail(supplier, job, contract)
        if detail.status not in ('SUBMITTING', 'TICKETING'):
            return _result(detail)
        db.execute('BEGIN IMMEDIATE')
        row, job, contract = _intent(db, identity, intercept_id)
        _policy(db, identity, row)
        changed = db.execute("UPDATE lp_intercepts SET attempted_at=?,updated_at=? WHERE id=? AND state='SUBMITTING' AND attempted_at IS NULL",
                             (_now(), _now(), intercept_id)).rowcount
        if changed != 1:
            raise ValueError('LP_INTERCEPT_ALREADY_ATTEMPTED')
        db.commit()
        # Marker is never cleared even if policy changes or process dies here.
        _blacklist_policy(identity)
        row, job, contract = _intent(db, identity, intercept_id)
        _policy(db, identity, row)
        try:
            supplier.ch5_cancel(job['supplier_order_no'])
            value = _result(_detail(supplier, job, contract))
        except Exception:
            value = {'status': 'unknown', 'code': 'LP_INTERCEPT_RESULT_UNCONFIRMED'}
        db.execute('UPDATE lp_intercepts SET native_result=?,updated_at=? WHERE id=?',
                   (json.dumps(value), _now(), intercept_id))
        return value
