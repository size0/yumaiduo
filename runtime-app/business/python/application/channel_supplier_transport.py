"""Final supplier exit for the shared service; legacy transport stays intact."""
import urllib.request
import urllib.error
import http.client
import ssl
import threading
import time

from integrations.liangpiao.client import TransportError
from .channel_policy import is_quote_only, ChannelPolicyViolation, consume_supplier_create

BASE = 'https://portal-web-v3.liangpiao.net.cn/api/v1'
# LiangPiaoAPI ch4/ch7 reads and ch5_preflight: the existing supplier contract
# specifies no order creation or balance freeze for this price enquiry.
READ_PATHS = frozenset({
    '/city/list', '/city/locate', '/region/list', '/brand/list',
    '/cinema/list', '/cinema/detail', '/movie/list', '/movie/detail',
    '/show/dates', '/show/list', '/show/detail', '/seat/list',
    '/recognize/seat-shot', '/recognize/confirm', '/order/preflight',
})


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise ChannelPolicyViolation('supplier.redirect')


class ReadTransport:
    def __init__(self, *, connection_factory=None, clock=None):
        self._factory=connection_factory or http.client.HTTPSConnection
        self._clock=clock or time.monotonic
        self._context=ssl.create_default_context()
        self._lock=threading.RLock()
        self._connection=None
        self._last_used=0

    def _close(self):
        if self._connection is not None:
            self._connection.close()
            self._connection=None

    def send(self,url,body,headers,timeout):
        if url not in {BASE+path for path in READ_PATHS}:
            raise ChannelPolicyViolation('supplier.path')
        # The fixed HTTPS origin ignores proxy environment variables and never
        # follows redirects. Reuse is limited to whitelisted read operations.
        with self._lock:
            if self._clock()-self._last_used>2:
                self._close()
            # Never replay signed bodies here: API-level retries must obtain
            # a new nonce/signature and retain the caller's retry policy.
            try:
                if self._connection is None:
                    self._connection=self._factory('portal-web-v3.liangpiao.net.cn',443,timeout=timeout,context=self._context)
                conn=self._connection
                conn.timeout=timeout
                if conn.sock is not None:
                    conn.sock.settimeout(timeout)
                conn.request('POST',url[len('https://portal-web-v3.liangpiao.net.cn'):],body=body.encode('utf-8'),headers=headers)
                response=conn.getresponse()
                if 300<=response.status<400:
                    raise ChannelPolicyViolation('supplier.redirect')
                raw=response.read(8*1024*1024+1)
                if len(raw)>8*1024*1024:
                    raise TransportError('SUPPLIER_RESPONSE_TOO_LARGE')
                if response.status>=400:
                    raise TransportError('SUPPLIER_READ_FAILED')
                self._last_used=self._clock()
                if response.will_close:
                    self._close()
                return response.status,raw.decode('utf-8')
            except (ChannelPolicyViolation,TransportError):
                self._close()
                raise
            except (OSError,ValueError,http.client.HTTPException):
                self._close()
                raise TransportError('SUPPLIER_READ_FAILED') from None

class PolicyTransport:
    def __init__(self, legacy, *, readonly=None):
        self.legacy = legacy
        self.readonly = readonly or ReadTransport()

    def send(self, url, body, headers, timeout):
        if is_quote_only():
            if url == BASE + '/order/create' and consume_supplier_create(body):
                return self.legacy.send(url, body, headers, timeout)
            if url not in {BASE + path for path in READ_PATHS}:
                raise ChannelPolicyViolation('supplier.path')
            return self.readonly.send(url, body, headers, timeout)
        return self.legacy.send(url, body, headers, timeout)
