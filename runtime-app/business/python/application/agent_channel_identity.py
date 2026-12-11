"""Additional exact rollout scopes shared by config, pricing and the stdio bridge."""
import json
import os


def channel_identity_allowed(identity):
    routes = json.loads(os.environ.get('AGENT_CHANNEL_ROUTES', '[]'))
    if not isinstance(routes, list) or len(routes) > 100:
        raise ValueError('CHANNEL_ROUTES_INVALID')
    keys = ('platform', 'tenant_id', 'shop_id', 'buyer_id')
    for route in routes:
        if (not isinstance(route, dict) or route.get('platform') not in ('taobao', 'pinduoduo')
                or any(not isinstance(route.get(k), str) or not route[k]
                       or len(route[k]) > 200 or any(c.isspace() or ord(c) < 32 for c in route[k])
                       or ('*' in route[k] and not (k == 'buyer_id' and route[k] == '*'))
                       for k in keys[1:])):
            raise ValueError('CHANNEL_ROUTES_INVALID')
    chat = identity.get('chat_id') if isinstance(identity, dict) else None
    return (isinstance(chat, str) and 0 < len(chat) <= 220
            and not any(ord(c) < 32 for c in chat)
            and isinstance(identity.get('buyer_id'), str) and 0 < len(identity['buyer_id']) <= 200
            and not any(c.isspace() or ord(c) < 32 or c == '*' for c in identity['buyer_id'])
            and any(all(identity.get(k) == route[k] for k in keys[:3])
                    and (route['buyer_id'] == '*' or identity.get('buyer_id') == route['buyer_id']) for route in routes))
