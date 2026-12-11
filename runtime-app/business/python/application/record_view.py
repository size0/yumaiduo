"""Local buyer read model; display never performs per-buyer upstream reads."""
import json
from datetime import timezone, timedelta
CHINA = timezone(timedelta(hours=8))


def buyer_profiles(rows):
    from integrations.yumaiduo.shop_client import PluginShopsClient, resolve_plugin_secret
    grouped = {}
    for row in rows:
        if row.get('platform', 'xianyu') != 'xianyu':
            continue
        key = tuple(str(row.get(k) or '') for k in ('tenant_id', 'shop_id', 'buyer_id'))
        if all(key):
            grouped.setdefault(key[0], set()).add(key[1:])
    result = {}
    if not grouped:
        return result
    try:
        client = PluginShopsClient(secret=resolve_plugin_secret(), timeout=5)
        for tenant, identities in grouped.items():
            keys = sorted(identities)
            for offset in range(0, len(keys), 1000):
                batch = keys[offset:offset + 1000]
                status, raw = client._post('/internal/buyers/read-batch', {
                    'tenant_id': tenant,
                    'buyers': [dict(zip(('shop_id', 'buyer_id'), key)) for key in batch],
                })
                data = json.loads(raw)
                if status != 200 or data.get('source') != 'local_profile_store':
                    return result
                for profile in data.get('profiles', []):
                    key = (profile.get('shop_id'), profile.get('buyer_id'))
                    if profile.get('tenant_id') == tenant and key in batch:
                        result[(tenant, *key)] = profile
    except (ValueError, OSError, RuntimeError, TypeError):
        pass
    return result


def buyer_names(rows, *, wait=False):
    # Compatibility: wait no longer means synchronous upstream enrichment.
    return {key: profile.get('buyer_name', '') for key, profile in buyer_profiles(rows).items()}
