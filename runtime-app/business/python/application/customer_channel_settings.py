"""Current shop configuration and enrollment projection; no platform writes."""
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
import json
import re
import sqlite3
from . import store


def binding_for(identity):
    path = Path(store.DATA) / 'channels.sqlite3'
    if identity['platform'] not in ('pinduoduo', 'taobao') or not path.is_file():
        return None
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro', uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='channel_bindings'").fetchone():
            return None
        rows = [json.loads(r[0]) for r in db.execute('SELECT payload FROM channel_bindings')]
    matches = [r for r in rows if all(r.get(k)==identity[k] for k in ('platform','tenant_id','shop_id')) and r.get('enabled')]
    return matches[0] if len(matches)==1 else None


def validate_features(features, identity, changed):
    reception = features['channel_reception']
    if identity['platform'] == 'xianyu' and 'channel_reception' in changed:
        from .xianyu_reception import validate_reception
        validate_reception(reception)
    buyers = [s for s in re.split(r'[\s,，]+', reception['test_buyers'].strip()) if s]
    if 'channel_reception' in changed and (len(buyers)>200 or any(not re.fullmatch(r'[A-Za-z0-9_-]{1,200}', b) for b in buyers)):
        raise ValueError('指定买家编号格式无效，最多200个，不能填写通配符')
    binding = binding_for(identity)
    if 'channel_reception' in changed and binding and reception['customer_scope']=='指定买家' and not buyers:
        registered = binding.get('_registered_allowed_buyer_ids', binding.get('allowed_buyer_ids')) or []
        if not [b for b in registered if b!='*']:
            raise ValueError('请填写指定买家编号，或选择全店接待')
    if 'channel_purchase' not in changed:
        return
    from .purchase_plan import purchase_product
    purchase = features['channel_purchase']
    if identity['platform'] == 'xianyu':
        if purchase['auto_send_card']:
            raise ValueError('闲鱼不启用自动商品卡')
        return
    product = purchase_product(SimpleNamespace(**purchase), identity['platform'])
    if bool(product['goods_id'])!=bool(product['sku_id']):
        raise ValueError('商品和规格编号请一起填写')
    if purchase['auto_send_card'] and identity['platform'] not in ('pinduoduo','taobao'):
        raise ValueError('自动商品卡需要已支持的平台，以及本店的商品和规格编号')
    if any(value and (not re.fullmatch(r'[1-9][0-9]{0,14}', value) or int(value)>=2**53) for value in (product['goods_id'],product['sku_id'])):
        raise ValueError('商品或规格编号超出发送接口支持范围')


def runtime_policy(identity, cfg, *, snapshot=None):
    from .customer_agent_settings import read_config
    snapshot = read_config(identity) if snapshot is None else snapshot
    values = snapshot['values']['features']
    from .purchase_plan import purchase_product
    purchase = values['channel_purchase']
    buyers = snapshot['channel_allowed_buyers']
    try:
        product = purchase_product(SimpleNamespace(**purchase), identity['platform'])
    except ValueError:
        product = dict(goods_id='', sku_id='', goods_url='', configuration_error='PRODUCT_CONFIGURATION_INVALID')
    taobao = ({'taobao_trade_epoch': snapshot.get('taobao_trade_epoch'), 'trade_capabilities': snapshot['trade_capabilities'],
               'auto_ship': values['order_ship']['auto_ship']} if identity['platform'] == 'taobao' else {})
    return {**taobao, 'config_sources':snapshot.get('sources',{}),'config_revision':snapshot['revision'], 'channel_pricing':snapshot['values']['channel_pricing'],'channel_fulfillment_epoch':snapshot.get('channel_fulfillment_epoch'),'reception': snapshot['values']['reception'], 'ticket_guide': {'enabled': values['ticket_image']['enabled'], 'sha256': snapshot['ticket_image_asset']['sha256']}, 'liangpiao_auto_ship': snapshot['supplier_status']['liangpiao']['automatic_shipping_enabled'], 'channel_allowed_buyers':buyers, 'channel_reception':values['channel_reception'], 'channel_purchase':dict(purchase, **product),
            'features': values, 'manual':values['manual'], 'call_manual':values['call_manual']}
