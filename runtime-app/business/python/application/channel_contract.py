"""Versioned channel envelopes; no ticket business decisions live here."""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime
from urllib.parse import urlsplit

PLATFORMS = frozenset({'xianyu', 'taobao', 'pinduoduo'})


class ChannelError(ValueError):
    def __init__(self, code, status=400):
        super().__init__(code)
        self.code, self.status = code, status


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def digest(value):
    return hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()


def identifier(value, name):
    if (not isinstance(value, str) or not value.strip() or value != value.strip()
            or len(value) > 200 or any(ord(c) < 32 for c in value)):
        raise ChannelError('INVALID_' + name.upper())
    return value


def shop_identity(value):
    result = {key: identifier(value.get(key), key) for key in ('platform', 'tenant_id', 'shop_id')}
    if result['platform'] not in PLATFORMS:
        raise ChannelError('PLATFORM_NOT_SUPPORTED')
    return result


def binding_allows_buyer(binding, buyer):
    from .channel_reception import allows_buyer
    return allows_buyer(binding.get('allowed_buyer_ids') or [], buyer, binding['platform'])


def channel_session_key(identity,buyer,chat,mode):
    """One canonical conversation key for channel messages and order facts."""
    if chat is not None:
        if mode=='buyer_scoped':raise ChannelError('BUYER_SCOPED_CHAT_MUST_BE_NULL')
        locator=['platform_chat',identifier(chat,'platform_chat_id')]
    elif mode=='buyer_scoped':locator=['buyer_scoped']
    else:raise ChannelError('PLATFORM_CHAT_ID_REQUIRED')
    return 'ch1_'+digest([1,*(identity[k] for k in ('platform','tenant_id','shop_id')),buyer,locator])


def validate_event(body, binding):
    if not isinstance(body, dict) or type(body.get('schema_version')) is not int or body['schema_version'] != 1:
        raise ChannelError('SCHEMA_VERSION_NOT_SUPPORTED')
    identity = shop_identity(body)
    if any(identity[k] != binding[k] for k in identity):
        raise ChannelError('BINDING_IDENTITY_MISMATCH', 403)
    if body.get('kind') != 'buyer.message':
        raise ChannelError('EVENT_KIND_NOT_SUPPORTED')
    buyer = identifier(body.get('buyer_id'), 'buyer_id')
    allow = binding.get('allowed_buyer_ids') or []
    from .channel_reception import allows_buyer
    if not allows_buyer(allow, buyer, binding['platform']):
        raise ChannelError('BUYER_OUTSIDE_BINDING_SCOPE', 403)
    chat = body.get('platform_chat_id')
    session_key=channel_session_key(identity,buyer,chat,binding.get('chat_identity_mode'))
    event = identifier(body.get('event_id'), 'event_id')
    text = body.get('text', '')
    if not isinstance(text, str) or len(text) > 20000:
        raise ChannelError('INVALID_MESSAGE_TEXT')
    attachments = body.get('attachments', [])
    if not isinstance(attachments, list) or len(attachments) > 1:
        raise ChannelError('SINGLE_ATTACHMENT_REQUIRED')
    refs = []
    for item in attachments:
        if isinstance(item, dict) and set(item) == {'source_url', 'url_sha256'}:
            refs.append(validate_source_image(item, platform=identity['platform'], source=body.get('source')))
            continue
        if not isinstance(item, dict) or set(item) != {'attachment_ref', 'sha256'}:
            raise ChannelError('INVALID_ATTACHMENT_REFERENCE')
        ref = identifier(item['attachment_ref'], 'attachment_ref')
        sha = item['sha256']
        if not isinstance(sha, str) or not re.fullmatch('[0-9a-f]{64}', sha):
            raise ChannelError('INVALID_ATTACHMENT_SHA256')
        refs.append({'attachment_ref': ref, 'sha256': sha})
    if not text.strip() and not refs:
        raise ChannelError('MESSAGE_EMPTY')
    occurred = body.get('occurred_at')
    try:
        parsed = datetime.fromisoformat(occurred.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError()
    except (AttributeError, ValueError, TypeError):
        raise ChannelError('OCCURRED_AT_WITH_TIMEZONE_REQUIRED') from None
    source = body.get('source')
    if source not in ('live', 'manual_history'):
        raise ChannelError('INVALID_EVENT_SOURCE')
    normalized = dict(schema_version=1, **identity, buyer_id=buyer, platform_chat_id=chat,
                      event_id=event, kind='buyer.message', text=text, attachments=refs,
                      occurred_at=occurred, source=source)
    if 'reply_consumer_id' in body:
        normalized['reply_consumer_id'] = identifier(body['reply_consumer_id'], 'reply_consumer_id')
    keys = [identity[k] for k in ('platform', 'tenant_id', 'shop_id')]
    return normalized, session_key, 'ev1_' + digest([1, *keys, event])


def validate_source_image(item, *, platform, source):
    """Allow verified live Taobao or PDD chat CDN image references, without fetching them here.

    url_sha256 identifies the exact supplied URL, never the image bytes or its
    original resolution. Existing uploaded-byte attachments remain separate.
    """
    if platform not in ('taobao', 'pinduoduo') or source != 'live':
        raise ChannelError('SOURCE_IMAGE_SCOPE_UNSUPPORTED')
    url = item['source_url']
    if (not isinstance(url, str) or not 1 <= len(url) <= 1024
            or not url.isascii() or any(ord(c) <= 32 or ord(c) == 127 for c in url)
            or '\\' in url):
        raise ChannelError('SOURCE_IMAGE_URL_NOT_ALLOWED')
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ''
        if (parsed.scheme != 'https' or parsed.username is not None or parsed.password is not None
                or parsed.port not in (None, 443) or parsed.fragment
                or not re.fullmatch(r'[a-z0-9.-]+', host)
                or not re.search(r'\.(?:png|jpe?g|webp|gif|bmp)$', parsed.path, re.I)):
            raise ValueError()
        if platform == 'pinduoduo':
            # Only the exact official chat-image CDN/path verified on PDD.
            # No transformed URL, alternate host, signed query or arbitrary fetch.
            if (host != 'chat-img.pddugc.com' or parsed.query
                    or not re.fullmatch(r'/chat-pic-mall-user-v1/\d{4}-\d{2}-\d{2}/'
                        r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.(?:png|jpe?g|webp)',
                        parsed.path, re.I)):
                raise ValueError()
        elif not any(host == suffix or host.endswith('.' + suffix)
                     for suffix in ('alicdn.com', 'taobaocdn.com', 'tbcdn.cn')):
            raise ValueError()
    except ValueError:
        raise ChannelError('SOURCE_IMAGE_URL_NOT_ALLOWED') from None
    expected = hashlib.sha256(url.encode('utf8')).hexdigest()
    if item['url_sha256'] != expected:
        raise ChannelError('INVALID_SOURCE_IMAGE_URL_SHA256')
    return {'source_url': url, 'url_sha256': expected}
