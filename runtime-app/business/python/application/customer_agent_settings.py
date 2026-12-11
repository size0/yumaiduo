"""Narrow new-console settings API backed by the existing scoped shop configuration."""
from copy import deepcopy
import hashlib
import json
import math
from . import shop_scope
from .customer_agent_settings_lock import configuration_guard
from .customer_agent_ledger import _identity
from .xianyu_reception import allowed_buyers, effective_reception

FEATURES = {
    'channel_reception': {'enabled': ('bool',), 'customer_scope': ('enum', '指定买家', '全店接待'), 'test_buyers': ('text', 4096), 'reply_mode': ('enum', '仅报价卡片', '自动客服回复')},
    'channel_purchase': {'goods_url': ('text', 2048), 'auto_send_card': ('bool',), 'goods_id': ('text', 24), 'sku_id': ('text', 24), 'spec_name': ('text', 100), 'quantity_unit_yuan': ('int', 1, 1000000), 'payment_match_mode': ('enum', '按购买数量核对', '按实付金额核对')},
    'manual': {'close_after_hours': ('int', 0, 36), 'close_on_status': ('choices', '已发货', '已退款', '交易关闭')},
    'call_manual': {'keyword': ('text', 100), 'reply': ('text', 2000)},
    'recognize_quote': {'auto_recognize': ('bool',), 'quote_ttl_minutes': ('int', 1, 1440)},
    'price_mismatch': {'mode': ('enum', '按识别成功处理', '按识别失败处理'), 'message': ('text', 2000)},
    'night_recognize': {'start': ('time',), 'end': ('time',), 'message': ('text', 2000)},
    'fish_reprice': {'need_user_confirm': ('bool',), 'unique_command': ('bool',), 'confirm_keyword': ('text', 50)},
    'reply': {'intelligent_qa_enabled': ('bool',), 'greeting_configured': ('bool',),
              'greeting_interval_hours': ('int', 0, 48), 'greeting_message_types': ('choices', '文字', '图片')},
    'message_delay': {'enabled': ('bool',), 'min_ms': ('int', 0, 30000), 'max_ms': ('int', 0, 30000)},
    'get_ticket_code': {'keyword': ('text', 50), 'no_ticket_reply': ('text', 2000)},
    'blacklist': {'reply': ('text', 2000)},
    'urge_order': {'delay_minutes': ('int', 0, 120), 'message': ('text', 2000)},
    'movie_remind': {'advance_minutes': ('int', 0, 60), 'message': ('text', 2000)},
    'urge_receive': {'delay_minutes': ('int', 0, 30), 'message': ('text', 2000)},
    'urge_review': {'delay_minutes': ('int', 0, 30), 'message': ('text', 2000)},
    'second_quote': {'enabled': ('bool',), 'wait_seconds': ('int', 5, 600), 'discount_percent': ('int', 1, 10)},
    'order_ship': {'auto_ship': ('bool',), 'force_ship': ('bool',), 'force_ship_reply': ('text', 2000)},
    'order_refund': {'auto_refund_on': ('choices', '出票失败', '校验金额/改价失败', '创建订单失败', '无有效报价记录'),
                     'weekdays': ('choices', '周一', '周二', '周三', '周四', '周五', '周六', '周日'),
                     'time_start': ('time',), 'time_end': ('time',), 'delay_seconds': ('int', 0, 600)},
    'ticket_image': {'enabled': ('bool',)},
    'amount_check': {'offshelf_reply': ('text', 2000)},
    'order_intercept': {'keyword': ('text', 50), 'message': ('text', 2000)},
    'order_auto_intercept': {'enabled': ('bool',), 'message': ('text', 2000)},
    'fallback_quote': {'enabled': ('bool',), 'mode': ('enum', '预估限价', '一口价'), 'price_capped': ('bool',)},
    'showtime_limit': {'remaining_minutes': ('int', 0, 360), 'message': ('text', 2000)},
    'ticket_release': {'mode': ('enum', '手动', '自动'), **{key: ('bool',) for key in ('allow_seat_change', 'speed_slow', 'speed_fast', 'speed_flash')}},
    'ticket_premium': {'enabled': ('bool',), 'cap_yuan': ('number', 0, 1000)},
}
RUNTIME = {
    'trade_capabilities': ('unified_taobao_trade_capabilities', {key: ('bool',) for key in ('reprice_trade', 'automatic_purchase', 'ship_order')}),
    'channel_pricing': ('unified_channel_pricing', {'enabled': ('bool',), 'discount_bps': ('int', 9900, 9900), 'rounding': ('enum', 'nearest')}),
    'memory': ('unified_memory', {'hours': ('int', 1, 24), 'messages': ('int', 5, 100)}),
    'reply_stage': ('unified_reply_stage', {'enabled': ('bool',), 'max_stage': ('int', 0, 3)}),
    'agent': ('unified_agent', {'persona': ('text', 6000), 'precautions': ('text', 4000), 'reply_style': ('text', 4000)}),
    'permissions': ('unified_permissions', {'auto_reprice': ('bool',), 'allow_probe': ('bool',)}),
    'reception': ('unified_reception', {'enabled': ('bool',), 'business_scope': ('enum', 'ticket', 'unrestricted'), 'takeover_seconds': ('int', 0, 300), 'human_pause_seconds': ('int', 0, 300)}),
    'knowledge': ('unified_knowledge', {'wanda': ('text', 20000), 'liangpiao': ('text', 20000), 'common': ('text', 42000)}),
    'notices': ('unified_notices', {'purchase_notice': ('text', 6000), 'paid_notice': ('text', 2000), 'greeting_notice': ('text', 2000)}),
}

def _check(identity):
    who = _identity(identity)
    expected = {k: str(who[k]) for k in ('platform', 'tenant_id', 'shop_id')}
    if shop_scope.current_identity() != expected:
        raise ValueError('SETTINGS_SCOPE_MISMATCH')

def read_config(identity, *, cfg=None, raw=None, model_connection=None, credentials=None):
    _check(identity)
    import settings
    cfg = settings.load() if cfg is None else cfg
    raw = shop_scope.read() if raw is None else raw
    from .store import load_credentials
    credentials = (load_credentials() or {}) if credentials is None else credentials
    runtime = raw.get('agent_runtime') or {}
    values = {'features': {section: {key: getattr(getattr(cfg, section), key) for key in fields}
                           for section, fields in FEATURES.items()}}
    # Newly connected reminders do not activate historical default copy on release.
    activation = runtime.get('unified_feature_activation') or {}
    if not (activation.get('order_ship') or {}).get('force_ship'):
        values['features']['order_ship']['force_ship'] = False
    if not (activation.get('order_refund') or {}).get('auto_refund_on'):
        values['features']['order_refund']['auto_refund_on'] = []
    if not (activation.get('order_auto_intercept') or {}).get('enabled'):
        values['features']['order_auto_intercept']['enabled'] = False
    if not (activation.get('order_intercept') or {}).get('keyword'):
        values['features']['order_intercept']['keyword'] = ''
    if not (activation.get('amount_check') or {}).get('offshelf_reply'):
        values['features']['amount_check']['offshelf_reply'] = ''
    from .customer_agent_ticket_guide import public_asset
    image_asset = public_asset(raw.get('ticket_image_asset'))
    if not (activation.get('ticket_image') or {}).get('enabled') or not image_asset['has_image']:
        values['features']['ticket_image']['enabled'] = False
    if identity['platform'] not in ('xianyu','pinduoduo','taobao') or not (activation.get('ticket_release') or {}).get('mode'):
        values['features']['ticket_release']['mode'] = '手动'
    if not (activation.get('reply') or {}).get('greeting_configured'):
        values['features']['reply']['greeting_configured'] = False
    if not (activation.get('night_recognize') or {}).get('message'):
        values['features']['night_recognize']['message'] = ''
    if not (activation.get('manual') or {}).get('close_on_status'):
        values['features']['manual']['close_on_status'] = []
    if not (activation.get('blacklist') or {}).get('reply'):
        values['features']['blacklist']['reply'] = ''
    for section, key in [('urge_order', 'delay_minutes'), ('movie_remind', 'advance_minutes'),
                         ('urge_receive', 'delay_minutes'), ('urge_review', 'delay_minutes')]:
        if not (activation.get(section) or {}).get(key):
            values['features'][section][key] = 0
    if not (activation.get('second_quote') or {}).get('enabled'):
        values['features']['second_quote']['enabled'] = False
    if not (activation.get('order_ship') or {}).get('auto_ship'):
        values['features']['order_ship']['auto_ship'] = False
    from .customer_channel_settings import binding_for
    binding = binding_for(identity)
    if identity['platform'] == 'xianyu':
        values['features']['channel_reception'] = effective_reception(raw, cfg.channel_reception.enabled)
        purchase = values['features']['channel_purchase']
        purchase['payment_match_mode'] = '按实付金额核对'
        purchase['auto_send_card'] = False
    if binding:
        from .channel_reception import console_reception
        reception = console_reception(binding)
        values['features']['channel_reception'] = {key: getattr(reception, key) for key in FEATURES['channel_reception']}
    initial_enabled = identity['platform'] != 'xianyu' or identity['shop_id'] == '2313315754'
    defaults = {'trade_capabilities': {key: False for key in ('reprice_trade', 'automatic_purchase', 'ship_order')}, 'channel_pricing': {'enabled': False, 'discount_bps': 9900, 'rounding': 'nearest'}, 'memory': {'hours': 24, 'messages': 50}, 'reply_stage': {'enabled': False, 'max_stage': 2},
                'permissions': {'auto_reprice': False, 'allow_probe': True}, 'reception': {'enabled': initial_enabled, 'business_scope': 'ticket', 'takeover_seconds': 0, 'human_pause_seconds': 0},
                'knowledge': {'wanda': '', 'liangpiao': '', 'common': '\n\n'.join(
                    '【' + label + '】\n' + str((runtime.get('unified_knowledge') or {}).get(key) or '')
                    for key, label in [('wanda', '万达'), ('liangpiao', '良票')]
                    if (runtime.get('unified_knowledge') or {}).get(key))}, 'notices': {'purchase_notice': '', 'paid_notice': '', 'greeting_notice': ''},
                'agent': {'persona': '', 'precautions': '', 'reply_style': ''}}
    for group, (storage, fields) in RUNTIME.items():
        if group == 'trade_capabilities' and identity['platform'] != 'taobao':
            continue
        saved = runtime.get(storage) or {}
        values[group] = {key: saved.get(key, defaults[group][key]) for key in fields}
    trade_caps = values.get('trade_capabilities', defaults['trade_capabilities'])
    if any(type(value) is not bool for value in trade_caps.values()):
        raise ValueError('TAOBAO_TRADE_CONFIGURATION_INVALID')
    taobao_epoch = runtime.get('taobao_trade_epoch') if identity['platform'] == 'taobao' else None
    if taobao_epoch is not None:
        from datetime import datetime
        if not isinstance(taobao_epoch, str) or datetime.fromisoformat(taobao_epoch.replace('Z', '+00:00')).tzinfo is None:
            raise ValueError('TAOBAO_TRADE_EPOCH_INVALID')
    if any(trade_caps.values()) and taobao_epoch is None:
        raise ValueError('TAOBAO_TRADE_EPOCH_REQUIRED')
    channel_enabled = values['features']['channel_reception']['enabled']
    agent_enabled = values['reception']['enabled']
    enabled = channel_enabled and agent_enabled
    values['features']['channel_reception']['enabled'] = enabled
    values['reception']['enabled'] = enabled
    from .model_config import public_connection, connection_snapshot
    model_connection = (connection_snapshot(cfg.assistant.model_name, credentials=credentials, raw=raw)
                        if model_connection is None else model_connection)
    values['model'] = public_connection(cfg.assistant.model_name, connection=model_connection)
    sources = {
        'model': values['model']['field_sources'],
        'agent': {key: 'shop_override' if (runtime.get('unified_agent') or {}).get(key) else 'runtime_default'
                  for key in ('persona', 'precautions', 'reply_style')},
        'reception': {
            'enabled': 'shop_override' if ('enabled' in (runtime.get('unified_reception') or {})
                       or 'channel_reception' in (raw.get('features') or {}) or binding) else 'server_settings',
            'components': {'agent_enabled': bool(agent_enabled), 'channel_enabled': bool(channel_enabled),
                           'channel_source': 'channel_binding' if binding else 'shop_override'
                                             if 'channel_reception' in (raw.get('features') or {}) else 'server_settings'},
        },
    }
    private_model = runtime.get('unified_model') or {}
    lp_shipping_activation = (activation.get('order_ship') or {}).get('liangpiao_auto_ship') is True
    revision = hashlib.sha256(json.dumps([values, private_model, lp_shipping_activation, image_asset] + ([taobao_epoch] if identity['platform'] == 'taobao' else []), sort_keys=True, ensure_ascii=False, allow_nan=False).encode()).hexdigest()
    from .channel_reception import effective_binding
    # Public capability flags only; shared supplier secrets never reach the UI.
    supplier_configured = bool(credentials.get('app_key') and credentials.get('app_secret'))
    return {'ok': True, 'revision': revision, 'values': values, 'sources': sources, 'scope': shop_scope.current_identity(), 'ticket_image_asset': image_asset,
            'channel_fulfillment_epoch': runtime.get('pdd_fulfillment_epoch'),
            **({'taobao_trade_epoch': taobao_epoch, 'trade_capabilities': values['trade_capabilities']} if identity['platform'] == 'taobao' else {}),
            'supplier_status': {'liangpiao': {'credentials_configured': supplier_configured,
                'recognition_and_quote_wired': True, 'automatic_purchase_wired': True,
                'automatic_shipping_enabled': values['features']['order_ship']['auto_ship'] and lp_shipping_activation,
                'automatic_purchase_enabled': values['features']['ticket_release']['mode'] == '自动' and (identity['platform'] != 'taobao' or values['trade_capabilities']['automatic_purchase']),
                'credential_source': 'existing_server_credentials', 'live_check_performed': False}},
            'channel_allowed_buyers': effective_binding(binding)['allowed_buyer_ids'] if binding else (
                allowed_buyers(values['features']['channel_reception']) if identity['platform'] == 'xianyu' else None),
            'limits': {'liangpiao_max_seats_per_order': 4},
            'capabilities': {'issuance_settings_only': False, 'automatic_purchase_enabled': values['features']['ticket_release']['mode'] == '自动' and (identity['platform'] != 'taobao' or values['trade_capabilities']['automatic_purchase'])},
            'source': 'runtime_shop_config'}

def _validate(value, rule):
    kind = rule[0]
    if kind == 'bool':
        valid = type(value) is bool
    elif kind == 'enum':
        valid = isinstance(value, str) and value in rule[1:]
    elif kind == 'text':
        valid = isinstance(value, str) and len(value) <= rule[1]
    elif kind == 'choices':
        valid = (isinstance(value, list) and len(value) == len(set(str(v) for v in value))
                 and all(isinstance(v, str) and v in rule[1:] for v in value))
    elif kind == 'time':
        import re
        valid = isinstance(value, str) and bool(re.fullmatch(r'(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9])?', value))
    else:
        valid = (type(value) is int if kind == 'int' else type(value) in (int, float))
        valid = valid and math.isfinite(value) and rule[1] <= value <= rule[2]
    if not valid:
        raise ValueError('配置值类型、范围或枚举无效')

def save_config(identity, args):
    _check(identity)
    try:
        if (not isinstance(args, dict) or set(args) != {'revision', 'changes'}
                or not isinstance(args['revision'], str) or not isinstance(args['changes'], dict)
                or not args['changes'] or len(json.dumps(args, ensure_ascii=False).encode('utf-8')) > (8 * 1024 * 1024 if 'ticket_image_asset' in args['changes'] else 256 * 1024)):
            raise ValueError('需要当前版本及本次修改字段')
        image_patch = None
        for group, patch in args['changes'].items():
            if group == 'trade_capabilities' and identity['platform'] != 'taobao':
                raise ValueError('交易权限分组仅适用于已登记淘宝店铺')
            if group == 'ticket_image_asset':
                from .customer_agent_ticket_guide import normalize_asset
                image_patch = normalize_asset(patch)
                continue
            if group == 'model':
                from .model_config import validate_patch
                validate_patch(patch)
            elif group == 'features':
                if not isinstance(patch, dict) or not patch:
                    raise ValueError('功能设置应为非空对象')
                for section, fields in patch.items():
                    if identity['platform']=='xianyu' and section=='channel_purchase' and fields!={'auto_send_card':False}:
                        raise ValueError('闲鱼不使用下单商品与规格配置，也不启用自动商品卡')
                    if section not in FEATURES or not isinstance(fields, dict) or not fields:
                        raise ValueError('不支持的功能分组')
                    for key, value in fields.items():
                        if key not in FEATURES[section]:
                            raise ValueError('不支持的配置字段')
                        _validate(value, FEATURES[section][key])
            else:
                if group not in RUNTIME or not isinstance(patch, dict) or not patch:
                    raise ValueError('不支持的配置分组')
                for key, value in patch.items():
                    if key not in RUNTIME[group][1]:
                        raise ValueError('不支持的配置字段')
                    _validate(value, RUNTIME[group][1][key])
        with shop_scope.LOCK, configuration_guard():
            current = read_config(identity)
            if args['revision'] != current['revision']:
                return {'ok': False, 'error': 'SETTINGS_CONFLICT', 'problems': ['配置已变化，请重新读取后合并修改']}
            candidate = deepcopy(current['values'])
            for group, patch in args['changes'].items():
                if group == 'features':
                    for section, fields in patch.items():
                        candidate[group][section].update(fields)
                elif group not in ('model', 'ticket_image_asset'):
                    candidate[group].update(patch)
            if not any(candidate['features']['ticket_release'][key] for key in ('speed_slow', 'speed_fast', 'speed_flash')):
                raise ValueError('至少启用一种良票票速')
            if candidate['features']['ticket_image']['enabled']:
                from .customer_agent_ticket_guide import public_asset
                if identity['platform'] != 'xianyu' or not public_asset(image_patch or shop_scope.read().get('ticket_image_asset'))['has_image']:
                    raise ValueError('请先选择并保存当前店铺的取票说明图；当前仅支持闲鱼')
            release_patch = (args['changes'].get('features') or {}).get('ticket_release') or {}
            if release_patch.get('mode') == '自动':
                from .store import load_credentials
                import re
                credentials = load_credentials() or {}
                if identity['platform'] not in ('xianyu','pinduoduo','taobao'):
                    raise ValueError('当前平台尚未接入自动采购')
                if identity['platform'] in ('pinduoduo', 'taobao'):
                    from .agent_channel_identity import channel_identity_allowed
                    if not channel_identity_allowed(identity):
                        raise ValueError('当前店铺未登记新客服订单通道')
                if not credentials.get('app_key') or not credentials.get('app_secret') or not re.fullmatch(r'1\d{10}', str(credentials.get('tel') or '')):
                    raise ValueError('请先配置服务端良票凭据和出票手机号')
            if identity['platform'] == 'taobao':
                from .customer_channel_settings import binding_for
                from .agent_channel_identity import channel_identity_allowed
                caps = candidate['trade_capabilities']
                if any(caps.values()) and (not binding_for(identity) or not channel_identity_allowed(identity)):
                    raise ValueError('当前店铺未登记淘宝原生订单通道')
                if candidate['features']['ticket_release']['mode'] == '自动' and not caps['automatic_purchase']:
                    raise ValueError('请显式启用淘宝自动采购权限，或同时切换手动模式')
                if caps['automatic_purchase'] and candidate['features']['ticket_release']['mode'] == '自动':
                    from .store import load_credentials
                    import re
                    credentials = load_credentials() or {}
                    purchase = candidate['features']['channel_purchase']
                    if not credentials.get('app_key') or not credentials.get('app_secret') or not re.fullmatch(r'1\d{10}', str(credentials.get('tel') or '')):
                        raise ValueError('请先配置服务端良票凭据和出票手机号')
                    if not purchase['auto_send_card'] or not purchase['goods_id'] or not purchase['sku_id']:
                        raise ValueError('请先配置淘宝真实商品规格并启用商品卡')
            delay = candidate['features']['message_delay']
            if delay['min_ms'] > delay['max_ms']:
                raise ValueError('延迟下限不能大于上限')
            confirm = candidate['features']['fish_reprice']
            if confirm['need_user_confirm'] and not confirm['unique_command'] and not confirm['confirm_keyword'].strip():
                raise ValueError('固定确认指令不能为空')
            if candidate['channel_pricing']['enabled'] and not (
                    identity['platform'] == 'pinduoduo' and identity['tenant_id'] == '107'
                    and identity['shop_id'] == '383244981'):
                raise ValueError('折扣补偿仅支持已登记的拼多多试运行店铺')
            from .customer_channel_settings import validate_features
            greeting = candidate['features']['reply']
            if identity['platform'] != 'xianyu' and (candidate['features']['order_ship']['force_ship'] or candidate['features']['order_refund']['auto_refund_on']):
                raise ValueError('本平台尚未接入强制发货与退款执行')
            if candidate['reception']['human_pause_seconds'] and identity['platform'] not in ('xianyu', 'pinduoduo'):
                raise ValueError('当前仅闲鱼与拼多多接入人工后等待')
            if candidate['features']['order_auto_intercept']['enabled'] and identity['platform'] != 'xianyu':
                raise ValueError('本平台退款事件与订单拦截尚未接入')
            if greeting['greeting_configured'] and identity['platform'] != 'xianyu':
                raise ValueError('本平台首次招呼发送尚未接入，当前仅支持闲鱼')
            if greeting['greeting_configured'] and (not greeting['greeting_message_types'] or not candidate['notices']['greeting_notice'].strip()):
                raise ValueError('请先在回复文案保存首次招呼文案，并选择触发消息类型')
            validate_features(candidate['features'], identity, set((args['changes'].get('features') or {})))
            raw = shop_scope.read()
            updates = {}
            for group, patch in args['changes'].items():
                if group == 'ticket_image_asset':
                    updates['ticket_image_asset'] = image_patch
                elif group == 'features':
                    features = deepcopy(raw.get('features') or {})
                    for section, fields in patch.items():
                        features.setdefault(section, {}).update(fields)
                    updates['features'] = features
                else:
                    runtime = updates.setdefault('agent_runtime', deepcopy(raw.get('agent_runtime') or {}))
                    if group == 'model':
                        from .model_config import validate_patch
                        runtime.setdefault('unified_model', {}).update(validate_patch(patch))
                    else:
                        runtime.setdefault(RUNTIME[group][0], {}).update(patch)
            opt_in = {'order_auto_intercept': 'enabled', 'order_intercept': 'keyword', 'night_recognize': 'message', 'blacklist': 'reply', 'manual': 'close_on_status',
                      'urge_order': 'delay_minutes', 'movie_remind': 'advance_minutes',
                      'urge_receive': 'delay_minutes', 'urge_review': 'delay_minutes', 'second_quote': 'enabled', 'order_ship': 'auto_ship', 'channel_purchase': 'auto_send_card', 'reply': 'greeting_configured', 'ticket_release': 'mode', 'ticket_image': 'enabled', 'amount_check': 'offshelf_reply'}
            image_enabled_patch = ((args['changes'].get('features') or {}).get('ticket_image') or {}).get('enabled')
            if image_patch and image_enabled_patch is None and not current['values']['features']['ticket_image']['enabled']:
                updates.setdefault('features', deepcopy(raw.get('features') or {})).setdefault('ticket_image', {})['enabled'] = False
            for section, key in opt_in.items():
                if key in ((args['changes'].get('features') or {}).get(section) or {}):
                    runtime = updates.setdefault('agent_runtime', deepcopy(raw.get('agent_runtime') or {}))
                    runtime.setdefault('unified_feature_activation', {}).setdefault(section, {})[key] = True
            for section, key in [('order_ship', 'force_ship'), ('order_refund', 'auto_refund_on')]:
                if key in ((args['changes'].get('features') or {}).get(section) or {}):
                    runtime = updates.setdefault('agent_runtime', deepcopy(raw.get('agent_runtime') or {}))
                    runtime.setdefault('unified_feature_activation', {}).setdefault(section, {})[key] = True
            if identity['platform']=='pinduoduo' and release_patch.get('mode')=='自动' and (current['values']['features']['ticket_release']['mode']!='自动' or not (raw.get('agent_runtime') or {}).get('pdd_fulfillment_epoch')):
                from datetime import datetime, timezone
                updates.setdefault('agent_runtime',deepcopy(raw.get('agent_runtime') or {}))['pdd_fulfillment_epoch']=datetime.now(timezone.utc).isoformat()
            if identity['platform'] == 'taobao' and any(candidate['trade_capabilities'].values()):
                old_caps = current['values']['trade_capabilities']
                first_enable = not (raw.get('agent_runtime') or {}).get('taobao_trade_epoch')
                purchase_enable = candidate['trade_capabilities']['automatic_purchase'] and not old_caps['automatic_purchase']
                mode_enable = release_patch.get('mode') == '自动' and current['values']['features']['ticket_release']['mode'] != '自动'
                if first_enable or purchase_enable or mode_enable:
                    from datetime import datetime, timezone
                    updates.setdefault('agent_runtime', deepcopy(raw.get('agent_runtime') or {}))['taobao_trade_epoch'] = datetime.now(timezone.utc).isoformat()
            ship_patch = (args['changes'].get('features') or {}).get('order_ship') or {}
            if 'auto_ship' in ship_patch:
                runtime = updates.setdefault('agent_runtime', deepcopy(raw.get('agent_runtime') or {}))
                runtime.setdefault('unified_feature_activation', {}).setdefault('order_ship', {})['liangpiao_auto_ship'] = ship_patch['auto_ship']
            channel_enabled = ((args['changes'].get('features') or {}).get('channel_reception') or {}).get('enabled')
            runtime_enabled = (args['changes'].get('reception') or {}).get('enabled')
            if channel_enabled is not None:
                updates.setdefault('agent_runtime', deepcopy(raw.get('agent_runtime') or {})).setdefault('unified_reception', {})['enabled'] = channel_enabled
            elif runtime_enabled is not None:
                updates.setdefault('features', deepcopy(raw.get('features') or {})).setdefault('channel_reception', {})['enabled'] = runtime_enabled
            shop_scope.update(updates)
            return read_config(identity)
    except (ValueError, TypeError, OverflowError) as exc:
        return {'ok': False, 'error': 'SETTINGS_VALIDATION', 'problems': [str(exc)]}
