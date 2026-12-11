"""Frozen quote purchase instructions; quantity validation never authorizes fulfillment.

Order facts must come from the authenticated platform adapter. There is no public
order/receipt ingestion endpoint here, no sending, and no supplier transaction.
"""
from copy import deepcopy
import hashlib
import json
import re
from urllib.parse import parse_qs, urlencode, urlsplit

from . import shop_scope

QUANTITY = '按购买数量核对'
AMOUNT = '按实付金额核对'
PURCHASE_PLATFORMS = frozenset({'pinduoduo', 'taobao'})
PRODUCT_HOSTS = {'taobao': ('item.taobao.com', 'detail.tmall.com'),
                 'pinduoduo': ('mobile.yangkeduo.com', 'mobile.pinduoduo.com')}


def quote_reference(value):
    """Only an explicit whole short ID, never a latest-quote or substring guess."""
    if not isinstance(value,str):
        return None
    found=re.fullmatch(r'(?:报价:)?([A-Za-z0-9_-]{1,24})',value.strip())
    return found.group(1) if found else None


def reference_plan(record,identity):
    """Resolve an exact quote owner and freeze its original purchase instructions.

    This is a reference, not payment verification or an executable Order. A new
    conversation screenshot may supersede a quote; it must not replace its plan.
    """
    if record is None:
        return dict(state='UNMATCHED',reason='QUOTE_NOT_FOUND')
    keys=('platform','tenant_id','shop_id','buyer_id','chat_id')
    if (identity.get('platform') not in PURCHASE_PLATFORMS
            or any(not identity.get(k) or getattr(record,k,None)!=identity[k] for k in keys)):
        return dict(state='UNMATCHED',reason='QUOTE_OWNER_MISMATCH')
    plan=record.metadata.get('purchase_plan')
    if not isinstance(plan,dict):
        return dict(state='UNMATCHED',reason='PURCHASE_PLAN_MISSING')
    if (any(plan.get(k)!=identity[k] for k in keys)
            or plan.get('quote_id')!=record.quote_id or plan.get('card_note')!=record.quote_id
            or plan.get('ticket_count')!=record.ticket_count
            or plan.get('quoted_amount_fen')!=record.total_sell_price_fen
            or type(plan.get('purchase_quantity')) is not int or plan['purchase_quantity']<=0
            or type(plan.get('quantity_unit_fen')) is not int or plan['quantity_unit_fen']<=0
            or type(plan.get('quoted_amount_fen')) is not int or plan['quoted_amount_fen']<=0
            or plan['purchase_quantity']*plan['quantity_unit_fen']!=plan['quoted_amount_fen']
            or not all(isinstance(plan.get(k),str) and re.fullmatch(r'[1-9][0-9]{0,23}',plan[k])
                       for k in ('goods_id','sku_id'))):
        return dict(state='UNMATCHED',reason='PURCHASE_PLAN_CHANGED')
    snapshot=plan.get('quote_snapshot')
    if (not isinstance(snapshot,dict) or record.provider not in ('WANDA','LIANGPIAO')
            or any(snapshot.get(k)!=getattr(record,k) for k in
                   ('provider','cinema','movie','show','selected_seats','demand_id','demand_rev'))
            or snapshot.get('provider_identity')!=record.metadata.get('provider_identity',{})):
        return dict(state='UNMATCHED',reason='QUOTE_SNAPSHOT_CHANGED')
    try:
        encoded=json.dumps(plan,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode('utf8')
    except (ValueError,TypeError):
        return dict(state='UNMATCHED',reason='PURCHASE_PLAN_INVALID')
    if len(encoded)>256*1024:
        return dict(state='UNMATCHED',reason='PURCHASE_PLAN_INVALID')
    return dict(state='REFERENCE_MATCHED',quote_id=record.quote_id,
                plan_sha256=hashlib.sha256(encoded).hexdigest(),purchase_plan=deepcopy(plan),
                payment_verified=False,fulfillment_allowed=False)


def purchase_product(cfg, platform):
    """Resolve operator-entered product identifiers; never fetch a supplied URL."""
    if platform == 'xianyu':
        goods, link = cfg.goods_id, getattr(cfg, 'goods_url', '')
        if not isinstance(goods, str) or (goods and not re.fullmatch(r'[1-9][0-9]{0,23}', goods)):
            raise ValueError('商品编号格式不正确')
        if not isinstance(link, str) or len(link) > 2048:
            raise ValueError('商品链接格式不正确')
        if link:
            try:
                parsed = urlsplit(link.strip())
                item = parse_qs(parsed.query, keep_blank_values=True).get('id', [])
                if (parsed.scheme != 'https' or parsed.hostname not in ('www.goofish.com', 'goofish.com', 'h5.m.goofish.com')
                        or parsed.username or parsed.password or parsed.port not in (None, 443) or parsed.fragment
                        or parsed.path not in ('/item', '/item.html') or len(item) != 1
                        or not re.fullmatch(r'[1-9][0-9]{0,23}', item[0])):
                    raise ValueError()
            except (ValueError, TypeError):
                raise ValueError('请填写包含 id 的闲鱼商品详情长链接，或只填写商品编号') from None
            if goods and goods != item[0]:
                raise ValueError('商品链接与商品编号不一致')
            goods = item[0]
        return dict(goods_id=goods, sku_id='', goods_url='https://www.goofish.com/item?id='+goods if goods else '')
    goods, sku = cfg.goods_id, cfg.sku_id
    for label, value in (('商品', goods), ('规格', sku)):
        if not isinstance(value, str) or (value and not re.fullmatch(r'[1-9][0-9]{0,23}', value)):
            raise ValueError(label + '编号格式不正确')
    link = getattr(cfg, 'goods_url', '')
    if not isinstance(link, str) or len(link) > 2048:
        raise ValueError('商品链接格式不正确')
    url_platform = platform if platform in PURCHASE_PLATFORMS else None
    if link:
        try:
            parsed = urlsplit(link.strip())
            matching = [p for p, hosts in PRODUCT_HOSTS.items() if parsed.hostname in hosts]
            if (parsed.scheme != 'https' or not matching or parsed.username or parsed.password
                    or parsed.port not in (None, 443) or parsed.fragment
                    or (url_platform is not None and matching != [url_platform])):
                raise ValueError()
            url_platform = matching[0]
            expected_path = '/item.htm' if url_platform == 'taobao' else '/goods.html'
            if parsed.path != expected_path:
                raise ValueError()
            query = parse_qs(parsed.query, keep_blank_values=True)
            name = 'id' if url_platform == 'taobao' else 'goods_id'
            item = query.get(name, [])
            sku_values = query.get('skuId' if url_platform == 'taobao' else 'sku_id', [])
            if (len(item) != 1 or not re.fullmatch(r'[1-9][0-9]{0,23}', item[0])
                    or len(sku_values) > 1 or (sku_values and not re.fullmatch(r'[1-9][0-9]{0,23}', sku_values[0]))):
                raise ValueError()
        except (ValueError, TypeError):
            raise ValueError('请填写当前平台包含商品编号的商品详情页长链接') from None
        if goods and goods != item[0]:
            raise ValueError('商品链接与商品编号不一致')
        if sku_values and sku and sku != sku_values[0]:
            raise ValueError('商品链接与规格编号不一致')
        goods = item[0]
        sku = sku or (sku_values[0] if sku_values else '')
    canonical = ''
    if goods and url_platform in PURCHASE_PLATFORMS:
        params = {'id': goods} if url_platform == 'taobao' else {'goods_id': goods}
        if sku:
            params['skuId' if url_platform == 'taobao' else 'sku_id'] = sku
        canonical = ('https://item.taobao.com/item.htm?' if url_platform == 'taobao' else
                     'https://mobile.yangkeduo.com/goods.html?') + urlencode(params)
    return dict(goods_id=goods, sku_id=sku, goods_url=canonical)


def build_purchase_plan(record, *, price_is_estimate=False):
    if (record.platform not in PURCHASE_PLATFORMS
            or (price_is_estimate and not (record.metadata.get('price_mode') == 'FIXED'
                or (record.provider == 'LIANGPIAO' and record.metadata.get('price_mode') == 'LIMIT')))
            or record.metadata.get('quote_kind') != 'ORDER_TOTAL'
            or record.metadata.get('inquiry_only') or not record.is_usable()
            or type(record.ticket_count) is not int or record.ticket_count <= 0):
        return None
    import settings
    with shop_scope.scope(record.tenant_id, record.shop_id, platform=record.platform):
        cfg = settings.load().channel_purchase
    try:
        product = purchase_product(cfg, record.platform)
    except ValueError:
        return None
    if (not product['goods_id'] or not product['sku_id']
            or type(cfg.quantity_unit_yuan) is not int or cfg.quantity_unit_yuan <= 0
            or cfg.payment_match_mode not in (QUANTITY, AMOUNT)):
        return None
    unit = cfg.quantity_unit_yuan * 100
    total = record.total_sell_price_fen
    settlement = (record.metadata or {}).get('channel_settlement')
    if type(settlement) is dict and settlement.get('quantity_unit_fen') == unit:
        # The settled plan already carries the whole-yuan card total, the buyer's
        # net payment and the exact quantity; reuse it instead of re-deriving.
        gross = settlement.get('card_total_fen')
        net = settlement.get('buyer_total_fen')
        quantity = settlement.get('purchase_quantity')
        if not (type(gross) is int and gross > 0 and gross % unit == 0
                and type(net) is int and net > 0
                and type(quantity) is int and quantity == gross // unit):
            return None
        total, total_sell_fen = gross, net
    else:
        if type(total) is not int or total <= 0 or total % unit:
            return None
        total_sell_fen = total
    note = record.quote_id
    if len(note) > 24:
        return None  # Old quote IDs remain unchanged; never truncate or select a latest quote.
    identity = {k:getattr(record,k) for k in ('platform','tenant_id','shop_id','buyer_id','chat_id')}
    if any(not isinstance(v,str) or not v for v in identity.values()):
        return None
    return dict(schema_version=1, **identity, platform_chat_id=record.platform_chat_id,
        quote_id=record.quote_id, **product, spec_name=cfg.spec_name,
        quantity_unit_fen=unit, purchase_quantity=total//unit, ticket_count=record.ticket_count,
        quoted_amount_fen=total_sell_fen, payment_match_mode=cfg.payment_match_mode, card_note=note,
        quote_snapshot=deepcopy(dict(provider=record.provider,cinema=record.cinema,movie=record.movie,
            show=record.show,selected_seats=record.selected_seats,demand_id=record.demand_id,
            demand_rev=record.demand_rev,provider_identity=record.metadata.get('provider_identity',{}))),
        image_binding_status='NOT_LINKED', fulfillment_authorized=False)


def check_order_facts(plan, facts):
    """Pure comparison report for normalized native facts, never a paid-event producer.

The eventual order-binding service must also validate current quote ownership,
validity, screenshot provenance, timestamps, and duplicate order/quote bindings.
"""
    if not isinstance(plan,dict) or not isinstance(facts,dict):
        raise ValueError('ORDER_FACTS_OBJECT_REQUIRED')
    identity_matches = all(facts.get(k)==plan.get(k) and bool(plan.get(k)) for k in (
        'platform','tenant_id','shop_id','buyer_id','quote_id','goods_id','sku_id'))
    identity_matches = identity_matches and plan.get('platform') in PURCHASE_PLATFORMS
    quantity_matches = (type(facts.get('purchase_quantity')) is int
        and facts['purchase_quantity'] > 0 and facts['purchase_quantity']==plan.get('purchase_quantity'))
    actual = facts.get('actual_paid_fen')
    amount_known = type(actual) is int and actual >= 0
    order_id = facts.get('platform_order_id')
    paid = bool(identity_matches and isinstance(order_id,str)
        and re.fullmatch(r'[A-Za-z0-9_-]{1,200}',order_id)
        and facts.get('currency')=='CNY' and facts.get('payment_state')=='PAID'
        and facts.get('after_sale_state')=='NONE' and amount_known)
    mode = plan.get('payment_match_mode')
    matched = bool(paid and quantity_matches and mode in (QUANTITY,AMOUNT)
        and (mode==QUANTITY or actual==plan.get('quoted_amount_fen')))
    return dict(policy_matches=matched, quantity_matches=bool(identity_matches and quantity_matches),
        payment_confirmed=paid, actual_paid_fen=actual if amount_known else None,
        quoted_amount_fen=plan.get('quoted_amount_fen'), purchase_quantity=plan.get('purchase_quantity'),
        ticket_count=plan.get('ticket_count'), fulfillment_authorized=False)
