"""Shop-specific configuration, isolated per request/event using ContextVar."""
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from functools import wraps
from .data_paths import DATA
from threading import RLock
from urllib.parse import urlparse, parse_qs
import hashlib
import json
import os
import tempfile

ROOT = DATA / 'shop_config'
CURRENT = ContextVar('shop_config_scope', default=('', ''))
PLATFORM = ContextVar('shop_config_platform', default='xianyu')
SECTION = ContextVar('shop_config_section', default='')
LOCK = RLock()
PLATFORMS = frozenset({'xianyu', 'taobao', 'pinduoduo'})


def validate_platform(platform):
    if not isinstance(platform, str) or platform not in PLATFORMS:
        raise ValueError('不支持的平台')
    return platform


def scope_key(platform, tenant_id, shop_id):
    """Stable complete shop identity; raw identifiers never become paths."""
    validate_platform(platform)
    tenant, shop = str(tenant_id or '').strip(), str(shop_id or '').strip()
    if not tenant or not shop:
        raise ValueError('请选择完整的租户和店铺')
    payload = json.dumps(['shop', 1, platform, tenant, shop],
                         ensure_ascii=False, separators=(',', ':'))
    return 'sh1_' + hashlib.sha256(payload.encode('utf-8')).hexdigest()


def current_identity():
    tenant, shop = CURRENT.get()
    return {'platform': PLATFORM.get(), 'tenant_id': tenant, 'shop_id': shop}


@contextmanager
def scope(tenant='', shop='', section='', *, platform='xianyu'):
    validate_platform(platform)
    tenant, shop = str(tenant or '').strip(), str(shop or '').strip()
    if bool(tenant) != bool(shop):
        raise ValueError('请选择完整的租户和店铺')
    token = CURRENT.set((tenant, shop))
    platform_token = PLATFORM.set(platform)
    part = SECTION.set(section)
    try:
        yield
    finally:
        SECTION.reset(part)
        PLATFORM.reset(platform_token)
        CURRENT.reset(token)


def path():
    tenant, shop = CURRENT.get()
    if not shop:
        return None
    key = scope_key(PLATFORM.get(), tenant, shop)
    return ROOT / (key + '.json')


def read():
    p = path()
    if p and not p.exists() and PLATFORM.get() == 'xianyu':
        # Legacy two-part files are read only. The next save writes the new key.
        tenant, shop = CURRENT.get()
        key = hashlib.sha256(json.dumps([tenant, shop]).encode()).hexdigest()
        p = ROOT / (key + '.json')
    if p and p.exists():
        value = json.loads(p.read_text(encoding='utf-8'))
        if not isinstance(value, dict):
            raise ValueError('店铺配置必须是对象')
        return value
    return {}


def update(fields):
    from .customer_agent_settings_lock import configuration_guard
    with LOCK, configuration_guard():
        p = path()
        if p is None:
            raise ValueError('请先选择目标店铺')
        data = read()
        data.update(deepcopy(fields))
        p.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=p.parent, suffix='.tmp')
        try:
            with os.fdopen(fd, 'w', encoding='utf-8') as out:
                json.dump(data, out, ensure_ascii=False, indent=2)
            os.replace(tmp, p)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)


def apply_settings(data):
    saved = read()
    data.apply_dict(saved.get('features') or {})
    if 'assistant' in saved:
        data.assistant.apply_dict(saved['assistant'])
    return data


def save_settings(data):
    if path() is None:
        return False
    values = data.to_dict()
    if SECTION.get() == 'assistant':
        update({'assistant': values['assistant']})
    else:
        update({'features': {k:v for k,v in values.items() if k != 'assistant'}})
    return True


def template(row):
    item = read().get('templates', {}).get(row['key'])
    return {**row, **deepcopy(item)} if item is not None else row


def save_template(key, text, channel, inherit=False, variant=None):
    import templates
    with LOCK:
        row = deepcopy(templates.find(key))
        if variant:
            row.setdefault('variants', {})[variant] = text
        elif channel == 'global':
            row['text'] = text
        elif inherit:
            defaults = templates.DEFAULT_CHANNEL_TEXT.get(key, {})
            row.setdefault('channel_text', {}).pop(channel, None)
            if channel in defaults:
                row['channel_text'][channel] = defaults[channel]
        else:
            row.setdefault('channel_text', {})[channel] = text
        values = read().get('templates', {})
        values[key] = {k:row.get(k, {}) for k in ('text','channel_text','variants')}
        update({'templates': values})


def http_scope(fn):
    @wraps(fn)
    def wrapped(self, *args, **kwargs):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        endpoint = parsed.path.rstrip('/').split('/')[-1]
        allowed = endpoint in ('assistant','settings','templates','qa','config-push','model-test') or '/api/preview/' in parsed.path or '/api/agent-runtime' in parsed.path
        tenant = query.get('tenant_id', [''])[0] if allowed else ''
        shop = query.get('shop_id', [''])[0] if allowed else ''
        platform = query.get('platform', ['xianyu'])[0] if allowed else 'xianyu'
        if bool(tenant) != bool(shop):
            return self._json({'error':'请选择完整的店铺'},400)
        try:
            validate_platform(platform)
        except ValueError as exc:
            return self._json({'error': str(exc)}, 400)
        with scope(tenant, shop, endpoint, platform=platform):
            return fn(self, *args, **kwargs)
    return wrapped


def by_identity(fn):
    @wraps(fn)
    def wrapped(first, *args, **kwargs):
        ident = first if isinstance(first, dict) else vars(first)
        with scope(ident.get('tenant_id',''), ident.get('shop_id',''),
                   platform=ident.get('platform', 'xianyu')):
            return fn(first, *args, **kwargs)
    return wrapped


def push(kind, tenant, shop, *, platform='xianyu'):
    """Copy a saved effective snapshot; shared credentials never enter snapshots."""
    import settings
    import templates
    from . import ticket_image
    if kind == 'assistant':
        fields = {'assistant': settings.load().assistant.to_dict()}
    elif kind == 'features':
        fields = {'features': {k:v for k,v in settings.load().to_dict().items() if k != 'assistant'},
                  'ticket_image_asset': ticket_image.load()}
    elif kind == 'templates':
        fields = {'templates': {row['key']: {k:templates.find(row['key']).get(k,{}) for k in ('text','channel_text','variants')}
                                for row in templates.TEMPLATES}}
    else:
        raise ValueError('未知推送类型')
    with scope(tenant, shop, platform=platform):
        update(fields)
        if any(read().get(k) != v for k,v in fields.items()):
            raise ValueError('推送后的配置核对失败')
    return {'ok':True, 'platform':platform, 'tenant_id':tenant, 'shop_id':shop, 'kind':kind}


def by_conversation(fn):
    @wraps(fn)
    def wrapped(self, conv, *args, **kwargs):
        with scope(getattr(conv, 'tenant_id', ''), getattr(conv, 'shop_id', ''),
                   platform=getattr(conv, 'platform', 'xianyu')):
            return fn(self, conv, *args, **kwargs)
    return wrapped
