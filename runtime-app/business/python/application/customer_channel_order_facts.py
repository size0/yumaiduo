"""Pure official PDD order projection; no legacy service or writes."""
import re


SUFFIX = "（客服邀请下单时添加的备注）"


def _require(condition, code="NATIVE_ORDER_INVALID", status=400):
    if not condition:
        raise ValueError(code)


def _id(value):
    _require(
        type(value) in (str, int)
        and bool(re.fullmatch(r"[1-9][0-9]{0,15}", str(value)))
    )
    return str(value)


def _time(value):
    _require(type(value) is int and value >= 0)
    return value / (1000 if value >= 10**12 else 1)


def parse_order(raw, *, allow_missing_quote=False):
    _require(isinstance(raw, dict))
    _require(all(k in raw for k in ("afterSalesInfo", "stepPayOrders", "tradeType")))
    note = raw.get("note")
    _require((isinstance(note, str) and len(note) <= 100) or (allow_missing_quote and note is None))
    match = re.fullmatch(
        r"(?:报价:)?([A-Za-z0-9_-]{1,21})(?:" + re.escape(SUFFIX) + r")?", note or ''
    )
    _require(match is not None or (allow_missing_quote and note in (None, '')), "ORDER_QUOTE_ID_REQUIRED")
    number = raw.get("orderSn")
    _require(
        isinstance(number, str) and bool(re.fullmatch(r"[0-9]{6}-[0-9]{15}", number))
    )
    goods = raw.get("orderGoodsList")
    _require(isinstance(goods, dict))
    qty = goods.get("goodsNumber")
    _require(type(qty) is int and 0 < qty <= 999999)
    status = {}
    for key in ("orderStatus", "payStatus", "groupStatus", "shippingStatus"):
        value = raw.get(key)
        _require(type(value) is int and 0 <= value <= 99)
        status[key] = value
    amount = raw.get("orderAmount")
    _require(type(amount) is int and 0 <= amount <= 10**9)
    paid_at, placed_at = _time(raw.get("payTime")), _time(raw.get("orderTime"))
    trade = raw.get("tradeType")
    _require(trade is None or type(trade) is int)
    refunded = status["payStatus"] in (3, 4)
    cancelled = status["orderStatus"] == 2
    after_sale = raw.get("afterSalesInfo") is not None or refunded
    # Official userAllOrder UI mapping: 1/2/1/0 is paid, grouped, awaiting shipment.
    # Deposits, split payments, refunds and ambiguous states remain non-payable.
    group_ready = status['groupStatus'] == 1 or (
        status['groupStatus'] == 0 and trade == 3
        and status['shippingStatus'] == 0 and raw.get('orderStatusStr') == '待发货'
    )
    paid = (
        status['orderStatus'] == 1 and status['payStatus'] == 2 and group_ready
        and status['shippingStatus'] in (0,1)
        and paid_at > 0
        and not after_sale
        # The current official status mapper treats tradeType 3 as a normal
        # fully paid order. Keep the grouped/paid tuple; type 1 is a deposit.
        and trade in (None, 0, 3)
        and raw.get("stepPayOrders") is None
    )
    state = (
        "REFUNDED"
        if status["payStatus"] == 4
        else "CANCELLED"
        if cancelled
        else "PAID"
        if paid
        else "UNPAID"
        if status["payStatus"] == 0 and not after_sale
        else "UNKNOWN"
    )
    return dict(
        platform="pinduoduo",
        platform_order_id=number,
        shop_id=_id(raw.get("mallId")),
        buyer_id=_id(raw.get("uid")),
        quote_id=match.group(1) if match else None,
        goods_id=_id(goods.get("goodsId")),
        sku_id=_id(goods.get("skuId")),
        purchase_quantity=qty,
        currency="CNY",
        order_amount_fen=amount,
        actual_paid_fen=amount if paid else None,
        payment_state=state,
        shipping_state='SHIPPED' if status['shippingStatus'] == 1 else 'UNSHIPPED' if status['shippingStatus'] == 0 else 'UNKNOWN',
        after_sale_state="PRESENT" if after_sale else "NONE",
        placed_at=placed_at,
        paid_at=paid_at,
        status=status,
    )

