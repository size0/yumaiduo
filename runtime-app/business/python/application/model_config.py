"""One model configuration for the admin connection test and buyer assistant."""
from application import store
import settings
from dataclasses import dataclass, field
from . import shop_scope
from integrations.model.connection import base_url

DEFAULT_BASE_URL = "https://api.deepseek.com"

@dataclass(frozen=True)
class ModelConnection:
    api_key: str = field(repr=False)
    model: str
    base_url: str = DEFAULT_BASE_URL
    protocol: str = 'deepseek'
    sources: dict = field(default_factory=dict, repr=False)

    def options(self):
        return dict(api_key=self.api_key, model=self.model, base_url=self.base_url, protocol=self.protocol)

def connection_snapshot(default_model, *, api_key=None, credentials=None, raw=None):
    credentials = (store.load_credentials() or {}) if credentials is None else credentials
    custom = credentials.get('model_protocol') == 'openai_chat'
    inherited = ModelConnection(api_key=api_key if api_key is not None else credentials.get('model_api_key', ''), model=credentials.get('custom_model_name', '') if custom else default_model, base_url=credentials.get('model_base_url', '') if custom else DEFAULT_BASE_URL, protocol='openai_chat' if custom else 'deepseek')
    raw = shop_scope.read() if raw is None else raw
    saved = (raw.get('agent_runtime') or {}).get('unified_model') or {}
    inherited_model_source = ('server_credentials' if custom else
                              'shop_legacy' if (raw.get('assistant') or {}).get('model_name') else 'server_settings')
    sources = {
        'model': 'shop_override' if saved.get('model') else inherited_model_source,
        'base_url': 'shop_override' if saved.get('base_url') else 'server_credentials' if custom else 'runtime_default',
        'api_key': 'shop_override' if saved.get('api_key') else
                   'provided_credentials' if api_key is not None and inherited.api_key else
                   'server_credentials' if inherited.api_key else 'missing',
    }
    return ModelConnection(api_key=saved.get('api_key') or inherited.api_key,
        model=saved.get('model') or inherited.model,
        base_url=saved.get('base_url') or inherited.base_url, protocol='openai_chat', sources=sources)


def validate_patch(patch):
    if not isinstance(patch, dict) or not patch or set(patch) - {'model', 'base_url', 'api_key'}:
        raise ValueError('模型配置字段无效')
    out = dict(patch)
    if 'model' in out and (not isinstance(out['model'], str) or not out['model'].strip()
                           or len(out['model']) > 160 or any(ord(c) < 32 for c in out['model'])):
        raise ValueError('请填写有效的模型名称')
    if 'base_url' in out:
        out['base_url'] = base_url(out['base_url'])
    if 'api_key' in out:
        key = out['api_key']
        if not isinstance(key, str) or len(key) > 4096 or any(ord(c) < 33 or ord(c) > 126 for c in key):
            raise ValueError('模型密钥格式无效')
        if not key:
            out.pop('api_key')
    return out


def public_connection(default_model, *, connection=None):
    value = connection_snapshot(default_model) if connection is None else connection
    return {'model': value.model, 'base_url': value.base_url,
            'key_configured': bool(value.api_key), 'key_hint': '••••' if value.api_key else '',
            'field_sources': value.sources,
            'source': 'shop_override' if (shop_scope.read().get('agent_runtime') or {}).get('unified_model') else 'inherited'}


def preview_connection(default_model, patch):
    current = connection_snapshot(default_model)
    changes = validate_patch(patch) if patch else {}
    return {'model': changes.get('model', current.model),
            'api_key': changes.get('api_key') or current.api_key,
            'endpoint': changes.get('base_url', current.base_url).rstrip('/') + '/chat/completions'}
