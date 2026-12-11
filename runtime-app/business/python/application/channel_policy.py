"""Execution policy shared by HTTP, conversation, AI and background actions.

QUOTE_ONLY is a persistent restriction on a conversation, not a caller-supplied
permission. A request may narrow an existing policy and can never broaden it.
"""
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps


LEGACY = "LEGACY"
QUOTE_ONLY = "QUOTE_ONLY"
_CURRENT = ContextVar("channel_execution_policy", default=LEGACY)
_PAID_ORDER = ContextVar("verified_native_paid_order", default=None)


class ChannelPolicyViolation(RuntimeError):
    def __init__(self, action):
        self.action = action
        self.code = "QUOTE_ONLY_OPERATION_BLOCKED"
        super().__init__(self.code)


class NativePaymentStale(ValueError):
    pass


def native_payment_platform_enabled(platform):
    # Add a platform only after its authenticated payment/refund contract is verified.
    return platform == 'pinduoduo'


def check_paid_order_time(order):
    import time
    from datetime import datetime, timezone, timedelta
    observed = (order.payload.get('native_order') or {}).get('observed_ts')
    if type(observed) not in (int, float) or not -30 <= time.time() - observed <= 90:
        raise NativePaymentStale('ORDER_OBSERVATION_STALE')
    starts = datetime.fromisoformat(order.show)
    if starts.tzinfo is None:
        starts = starts.replace(tzinfo=timezone(timedelta(hours=8)))
    if datetime.now(timezone.utc) >= starts:
        raise ValueError('ORDER_SHOW_ALREADY_STARTED')


def is_quote_only(conversation=None):
    return (_CURRENT.get() == QUOTE_ONLY
            or getattr(conversation, "execution_policy", LEGACY) != LEGACY
            or getattr(conversation, "platform", "xianyu") != "xianyu")


@contextmanager
def execution_scope(policy=LEGACY, conversation=None):
    if policy not in (LEGACY, QUOTE_ONLY):
        raise ValueError("UNKNOWN_CHANNEL_POLICY")
    effective = QUOTE_ONLY if policy == QUOTE_ONLY or is_quote_only(conversation) else LEGACY
    token = _CURRENT.set(effective)
    try:
        yield
    finally:
        _CURRENT.reset(token)


def require_transaction(action, conversation=None):
    permit = _PAID_ORDER.get()
    if permit and action in ("payment.confirmed", "order.persist") and conversation is not None:
        order = permit['order']
        if (native_payment_platform_enabled(order.platform)
                and getattr(conversation, 'platform', '') == order.platform
                and all(getattr(conversation, k, None) == getattr(order, k) for k in
                        ('tenant_id', 'shop_id', 'buyer_id', 'chat_id', 'quote_id'))):
            return
    if is_quote_only(conversation):
        raise ChannelPolicyViolation(action)


@contextmanager
def paid_order_scope(order, out_order_no):
    """An authenticated native payment authorizes this one core order action."""
    native = order.payload.get('native_order') or {}
    facts = native.get('facts') or {}
    if (not native_payment_platform_enabled(order.platform) or order.payment_state != 'CONFIRMED'
            or native.get('quantity_policy_matches') is not True
            or facts.get('payment_state') != 'PAID' or facts.get('after_sale_state') != 'NONE'
            or not all(getattr(order, k) for k in ('tenant_id','shop_id','buyer_id','chat_id','quote_id'))
            or any(facts.get(k) != getattr(order, k) for k in
                   ('platform','tenant_id','shop_id','buyer_id','quote_id','platform_order_id'))):
        raise ChannelPolicyViolation('unverified.native.payment')
    check_paid_order_time(order)
    token = _PAID_ORDER.set(dict(order=order, out_order_no=out_order_no, unused=True))
    try:
        yield
    finally:
        _PAID_ORDER.reset(token)


def consume_supplier_create(body):
    """Only the reserved external id can cross the supplier write boundary once."""
    import json
    permit = _PAID_ORDER.get()
    try:
        payload = json.loads(body)
    except (ValueError, TypeError):
        return False
    if (not permit or not permit['unused'] or not isinstance(payload, dict)
            or payload.get('outOrderNo') != permit['out_order_no']):
        return False
    from .supplier_test_guard import supplier_test_payload_allowed
    if not supplier_test_payload_allowed(permit['order'], payload):
        return False
    check_paid_order_time(permit['order'])
    permit['unused'] = False
    return True


def scoped_conversation(fn):
    @wraps(fn)
    def wrapped(self, conv, *args, **kwargs):
        with execution_scope(conversation=conv):
            return fn(self, conv, *args, **kwargs)
    return wrapped
