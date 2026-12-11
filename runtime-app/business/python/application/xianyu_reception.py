"""Reception policy for explicitly enrolled cloud shops, isolated by shop_scope."""
import re

SHOP = dict(platform='xianyu', tenant_id='107', shop_id='2313315754')
SHOP_IDS = frozenset(('2313315754', '3341827408', '2221355156986'))
DEFAULT_BUYER = '2464035965'


def supported_identity(identity):
    return (isinstance(identity, dict) and identity.get('platform') == SHOP['platform']
            and identity.get('tenant_id') == SHOP['tenant_id'] and isinstance(identity.get('shop_id'), str) and identity.get('shop_id') in SHOP_IDS
            and all(isinstance(identity.get(k), str) and re.fullmatch(r'\d{1,64}', identity[k])
                    for k in ('buyer_id', 'chat_id')))


def effective_reception(raw, enabled):
    from . import shop_scope
    original = shop_scope.current_identity().get('shop_id') == SHOP['shop_id']
    saved = (raw.get('features') or {}).get('channel_reception') or {}
    return {**dict(enabled=enabled, customer_scope='指定买家' if original else '全店接待', test_buyers=DEFAULT_BUYER if original else '',
                   reply_mode='自动客服回复'), **saved}


def allowed_buyers(reception):
    if reception['customer_scope'] == '全店接待':
        return ['*']
    return list(dict.fromkeys(re.split(r'[\s,，]+', reception['test_buyers'].strip()))) if reception['test_buyers'].strip() else []


def validate_reception(reception):
    buyers = allowed_buyers(reception)
    if reception['customer_scope'] == '指定买家' and not buyers:
        raise ValueError('请填写指定买家编号，或选择全店接待')
    if reception['customer_scope'] == '指定买家' and (len(buyers) > 200 or any(not re.fullmatch(r'\d{1,64}', b) for b in buyers)):
        raise ValueError('闲鱼买家编号须为1至64位数字，最多200个；不能填写昵称或通配符')
