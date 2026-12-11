"""Console-controlled reception policy; device binding is never mutated here."""
import re
import json

from . import shop_scope

CONNECTED_PLATFORMS = frozenset({'pinduoduo', 'taobao'})

def allows_buyer(buyers, buyer, platform):
    return isinstance(buyer, str) and bool(buyer) and buyer != '*' and (
        (not buyers and platform not in CONNECTED_PLATFORMS)
        or (platform in CONNECTED_PLATFORMS and '*' in buyers) or buyer in buyers)


def console_reception(binding):
    """Preserve the current live reception mode until the operator saves it."""
    import settings
    with shop_scope.scope(binding['tenant_id'], binding['shop_id'], platform=binding['platform']):
        scoped = (shop_scope.read().get('features') or {}).get('channel_reception')
        if binding['platform'] == 'taobao':
            # Never merge historical PDD global fields, even when this shop
            # overrides only one setting (e.g. enabled). Start with enrollment
            # defaults and apply only this exact shop's raw saved fields.
            parsed = settings.Settings()
            buyers = binding.get('_registered_allowed_buyer_ids', binding.get('allowed_buyer_ids')) or []
            parsed.channel_reception.customer_scope = '全店接待' if '*' in buyers else '指定买家'
            parsed.channel_reception.reply_mode = '自动客服回复' if binding.get('send_scope') == 'CORE_REPLY' else '仅报价卡片'
            if isinstance(scoped, dict):
                parsed.apply_dict({'channel_reception': scoped})
            return parsed.channel_reception
        reception = settings.load().channel_reception
        configured = 'channel_reception' in (shop_scope.read().get('features') or {})
        if binding['platform'] == 'pinduoduo':
            # Historical unscoped reception configuration belongs to the
            # original PDD rollout. It is not a Taobao shop authorization.
            try:
                global_config = json.loads(settings.CONFIG_FILE.read_text(encoding='utf8'))
                configured |= 'channel_reception' in global_config
            except (OSError, ValueError, TypeError):
                pass
    if not configured:
        buyers = binding.get('_registered_allowed_buyer_ids', binding.get('allowed_buyer_ids')) or []
        reception.customer_scope = '全店接待' if '*' in buyers else '指定买家'
        reception.reply_mode = '自动客服回复' if binding.get('send_scope') == 'CORE_REPLY' else '仅报价卡片'
    return reception


def effective_binding(binding):
    if binding.get('platform') not in CONNECTED_PLATFORMS:
        return dict(binding)
    reception = console_reception(binding)
    registered = list(binding.get('_registered_allowed_buyer_ids', binding.get('allowed_buyer_ids')) or [])
    buyers = [buyer for buyer in registered if buyer != '*']
    if reception.customer_scope == '全店接待':
        buyers = ['*']
    elif reception.test_buyers.strip():
        buyers = list(dict.fromkeys(re.split(r'[\s,，]+', reception.test_buyers.strip())))
    scope = 'CORE_REPLY' if reception.reply_mode == '自动客服回复' else 'QUOTE_ONLY_CARD'
    return dict(binding, allowed_buyer_ids=buyers, send_scope=scope,
                _registered_allowed_buyer_ids=registered,
                reception_enabled=reception.enabled, customer_scope=reception.customer_scope)
