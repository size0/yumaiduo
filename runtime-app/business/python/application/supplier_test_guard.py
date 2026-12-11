"""Operator-registered, per-order supplier cap for a designated production test."""
import json
from datetime import datetime, timezone
from dataclasses import replace
from .channel_contract import digest
from .data_paths import DATA

FIELDS = ('platform','tenant_id','shop_id','buyer_id','quote_id','platform_order_id')


def identity(order):
    return {k:getattr(order,k) for k in FIELDS}


def guard_path(order):
    return DATA / 'supplier_test_guards' / (digest(identity(order)) + '.json')


def load_guard(order):
    path = guard_path(order)
    frozen = order.payload.get('supplier_test_guard')
    if not path.exists():
        if frozen:
            raise ValueError('SUPPLIER_TEST_GUARD_MISSING')
        return None
    try:
        guard = json.loads(path.read_text(encoding='utf-8'))
        valid = (isinstance(guard,dict) and guard.get('version') == 1
                 and guard.get('enabled') is True and order.provider == 'LIANGPIAO'
                 and all(guard.get(k) == getattr(order,k) for k in FIELDS)
                 and type(guard.get('max_price_fen')) is int and guard['max_price_fen'] == 100)
        expiry = datetime.fromisoformat(guard['expires_at'].replace('Z','+00:00'))
        valid = valid and expiry.tzinfo is not None and expiry > datetime.now(timezone.utc)
        if not valid:
            raise ValueError()
    except (ValueError, TypeError, KeyError, AttributeError):
        raise ValueError('SUPPLIER_TEST_GUARD_INVALID') from None
    fingerprint = digest(guard)
    if frozen and frozen != {'fingerprint':fingerprint,'max_price_fen':100}:
        raise ValueError('SUPPLIER_TEST_GUARD_CHANGED')
    return {'fingerprint':fingerprint,'max_price_fen':100}


def apply_supplier_test_guard(order, conv):
    guard = load_guard(order)
    if guard is None:
        return None
    # Only the restored execution copy changes; pricing records stay intact.
    conv.quote = replace(conv.quote, max_price_fen=100)
    order.payload['supplier_test_guard'] = guard
    return guard


def supplier_test_payload_allowed(order, payload):
    try:
        guard = load_guard(order)
        if guard is None:
            return True
        return (order.payload.get('supplier_test_guard') == guard
                and type(payload.get('maxPrice')) is int and payload['maxPrice'] == 100)
    except (ValueError, TypeError, KeyError, AttributeError):
        return False
