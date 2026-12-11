"""Frozen paid-order procurement. Only the Runtime worker calls this module.

The SQLite attempt marker is committed before the one supplier write. Neither
timeouts nor process restarts authorize another create request.
"""
import base64
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import time
from datetime import datetime
from urllib.parse import urlsplit


class FixedTransport:
    paths = ('/api/v1/order/create', '/api/v1/order/detail')
    def send(self, url, body, headers, timeout):
        target = urlsplit(url)
        if (target.scheme != 'https' or target.netloc != 'portal-web-v3.liangpiao.net.cn'
                or target.path not in self.paths
                or target.query or target.fragment):
            raise ValueError('LP_TRANSPORT_TARGET_REJECTED')
        connection = http.client.HTTPSConnection(target.hostname, timeout=timeout)
        try:
            connection.request('POST', target.path, body.encode('utf-8'), headers)
            response = connection.getresponse()
            data = response.read(8 * 1024 * 1024 + 1)
            if response.status != 200 or len(data) > 8 * 1024 * 1024:
                raise ValueError('LP_TRANSPORT_RESPONSE_REJECTED')
            return response.status, data.decode('utf-8')
        finally:
            connection.close()


def _pickup_link(value):
    # Only the supplier's buyer-facing, price-free pickup page; no guessed URLs.
    if not isinstance(value, str) or len(value) > 2000 or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value):
        return None
    try:
        url = urlsplit(value)
        if (url.scheme == 'https' and url.netloc == 't-v3.liangpiao.net.cn'
                and not url.username and not url.password and not url.port
                and url.path not in ('', '/') and not url.fragment):
            return value
    except ValueError:
        pass
    return None


def _ticket_image_url(value):
    if not isinstance(value, str) or len(value) > 2000 or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError('LP_TICKET_IMAGES_UNVERIFIED')
    u = urlsplit(value)
    if (u.scheme != 'https' or u.netloc not in ('image.quanma51.com', 'img.yinghuasuan.com') or u.username or u.password
            or u.port or not u.path or u.fragment):
        raise ValueError('LP_TICKET_IMAGE_ORIGIN_REJECTED')
    return value


def _original_ticket_png(urls):
    from PIL import Image
    if not isinstance(urls, list) or not 1 <= len(urls) <= 16:
        raise ValueError('LP_TICKET_IMAGES_REQUIRED')
    images, total_bytes, total_pixels = [], 0, 0
    deadline = time.monotonic() + 15
    for url in dict.fromkeys(urls):
        url = _ticket_image_url(url)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError('LP_TICKET_IMAGE_TIMEOUT')
        target = urlsplit(url)
        connection = http.client.HTTPSConnection(target.hostname, timeout=remaining)
        try:
            connection.request('GET', target.path + ('?' + target.query if target.query else ''))
            response = connection.getresponse()
            mime = (response.getheader('Content-Type') or '').split(';')[0].lower()
            if response.status != 200 or mime not in ('image/png', 'image/jpeg', 'image/webp'):
                raise ValueError('LP_TICKET_IMAGE_FORMAT_REJECTED')
            chunks, size = [], 0
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ValueError('LP_TICKET_IMAGE_TIMEOUT')
                sock = connection.sock or getattr(getattr(getattr(response, 'fp', None), 'raw', None), '_sock', None)
                if sock is not None:
                    sock.settimeout(remaining)
                chunk = response.read1(min(65536, 5 * 1024 * 1024 + 1 - size))
                if time.monotonic() >= deadline:
                    raise ValueError('LP_TICKET_IMAGE_TIMEOUT')
                if not chunk:
                    break
                chunks.append(chunk)
                size += len(chunk)
                if size > 5 * 1024 * 1024:
                    raise ValueError('LP_TICKET_IMAGE_TOO_LARGE')
            data = b''.join(chunks)
        finally:
            connection.close()
        total_bytes += len(data)
        if len(data) > 5 * 1024 * 1024 or total_bytes > 16 * 1024 * 1024:
            raise ValueError('LP_TICKET_IMAGE_TOO_LARGE')
        with Image.open(io.BytesIO(data)) as image:
            if image.format not in ('PNG', 'JPEG', 'WEBP') or getattr(image, 'n_frames', 1) != 1:
                raise ValueError('LP_TICKET_IMAGE_FORMAT_REJECTED')
            total_pixels += image.width * image.height
            if min(image.size) < 1 or total_pixels > 24000000:
                raise ValueError('LP_TICKET_IMAGE_TOO_LARGE')
            image.load()
            rgba = image.convert('RGBA')
            white = Image.new('RGBA', image.size, 'white')
            white.alpha_composite(rgba)
            images.append(white.convert('RGB'))
    width, height = max(i.width for i in images), sum(i.height for i in images)
    if width * height > 24000000:
        raise ValueError('LP_TICKET_IMAGE_TOO_LARGE')
    combined = Image.new('RGB', (width, height), 'white')
    top = 0
    for image in images:
        combined.paste(image, ((width - image.width) // 2, top))
        top += image.height
    output = io.BytesIO()
    if time.monotonic() >= deadline:
        raise ValueError('LP_TICKET_IMAGE_TIMEOUT')
    combined.save(output, format='PNG')
    if time.monotonic() >= deadline:
        raise ValueError('LP_TICKET_IMAGE_TIMEOUT')
    if output.tell() > 5 * 1024 * 1024:
        raise ValueError('LP_TICKET_IMAGE_TOO_LARGE')
    return base64.b64encode(output.getvalue()).decode('ascii')


def _now():
    return int(time.time() * 1000)


def _millis(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('LP_TIMEZONE_REQUIRED')
    return parsed.timestamp() * 1000


def _positive(value):
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _policy(identity):
    from .customer_agent_settings import read_config
    from .xianyu_reception import allowed_buyers, supported_identity
    snapshot = read_config(identity)
    values = snapshot['values']
    reception = values['features']['channel_reception']
    buyers = snapshot.get('channel_allowed_buyers') if identity.get('platform') == 'taobao' else allowed_buyers(reception)
    from .agent_channel_identity import channel_identity_allowed
    supported = supported_identity(identity) or (identity.get('platform') in ('pinduoduo', 'taobao') and channel_identity_allowed(identity))
    return (supported and isinstance(buyers, list) and values['reception']['enabled']
            and (identity.get('platform') != 'taobao' or snapshot.get('trade_capabilities', {}).get('automatic_purchase') is True)
            and reception['enabled'] and ('*' in buyers or identity['buyer_id'] in buyers)
            and values['features']['ticket_release']['mode'] == '自动')


def _blacklist_policy(identity):
    from .customer_agent_settings import read_config
    if read_config(identity)['values']['features'].get('blacklist', {}).get('reply', '').strip():
        if identity.get('platform') == 'taobao':
            raise ValueError('LP_TAOBAO_BLACKLIST_POLICY_NOT_AVAILABLE')
        from integrations.yumaiduo.shop_client import read_blacklist
        secret = os.environ.get('YUMAIDUO_WEBHOOK_SECRET') or json.loads(Path(os.environ['YUMAIDUO_SECRET_FILE']).read_text(encoding='utf-8'))['webhookSecret']
        result = read_blacklist(identity['buyer_id'], tenant_id=identity['tenant_id'], secret=secret)
        if result.get('ok') is not True or result.get('blacklisted') is not False:
            raise ValueError('LP_BUYER_NOT_AUTHORIZED')


def _load(db, identity, job_id):
    from .xianyu_reception import supported_identity
    from .agent_channel_identity import channel_identity_allowed
    if not supported_identity(identity) and not (identity.get('platform') in ('pinduoduo', 'taobao') and channel_identity_allowed(identity)):
        raise ValueError('LP_SCOPE_REJECTED')
    row = db.execute('SELECT * FROM lp_fulfillments WHERE id=?', (job_id,)).fetchone()
    if row is None:
        raise ValueError('LP_JOB_NOT_FOUND')
    row = dict(row)
    contract = json.loads(row['contract'])
    digest = lambda value: hashlib.sha256(json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()
    scope = digest([identity[k] for k in ('platform', 'tenant_id', 'shop_id', 'buyer_id', 'chat_id')])
    key = digest([identity[k] for k in ('platform', 'tenant_id', 'shop_id')] + [row['platform_order_id']])
    if (row['scope'] != scope or contract.get('identity') != identity or row['order_key'] != key
            or row['id'] != 'lp:' + key or row['out_no'] != 'LP' + key[:40]):
        raise ValueError('LP_JOB_IDENTITY_MISMATCH')
    reference = db.execute('SELECT kind,body FROM references_store WHERE id=? AND scope=?', (row['contract_reference'], scope)).fetchone()
    if not reference or reference['kind'] != 'liangpiao_supplier_contract' or json.loads(reference['body']) != contract:
        raise ValueError('LP_CONTRACT_MISMATCH')
    command = db.execute("SELECT * FROM commands WHERE id=? AND scope=? AND type IN ('reprice','payment_contract') AND status='succeeded'", (row['operation_id'], scope)).fetchone()
    link = db.execute('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?', (scope, row['platform_order_id'])).fetchone()
    if not link or link[0] != row['operation_id'] or (identity['platform'] not in ('pinduoduo', 'taobao') and not command):
        raise ValueError('LP_PAYMENT_OPERATION_REQUIRED')
    manual = contract.get('manual_paid_contract_id') is not None
    if manual:
        from .customer_manual_paid import payment_body
        body, _, receipt = payment_body(db, row, identity)
    elif identity['platform']=='pinduoduo':
        from .customer_channel_payment import payment_body
        body, _, _ = payment_body(db,row,identity)
        receipt = None
    elif identity['platform'] == 'taobao':
        from .customer_taobao_payment import payment_body
        body, _, _ = payment_body(db, row, identity)
        receipt = None
    else:
        body, receipt = json.loads(command['body']), json.loads(command['receipt'] or '{}')
    if not manual and command is not None and command['type'] == 'payment_contract':
        proof = body.get('payment_evidence') or {}
        paid_ms, observed_ms = _millis(proof.get('paid_at', '')), _millis(proof.get('observed_at', ''))
        current = db.execute('SELECT body FROM order_facts WHERE scope=? AND order_id=?', (scope,row['platform_order_id'])).fetchone()
        latest = json.loads(current[0]) if current else {}
        if (proof.get('buyer_verified') is not True or proof.get('after_sale_pending') or proof.get('unpaid')
                or not 0 < paid_ms <= observed_ms <= _now()+2000
                or receipt.get('paid_at') != proof.get('paid_at') or receipt.get('observed_at') != proof.get('observed_at')
                or latest.get('paid_at') != proof.get('paid_at')
                or receipt.get('kind') != 'verified_platform_payment' or receipt.get('price_change_executed') is not False
                or proof.get('identity') != identity or proof.get('order_id') != row['platform_order_id']
                or proof.get('paid') is not True or proof.get('status') != 2 or not proof.get('paid_at')
                or proof.get('amount_cents') != contract.get('total_sell_cents')):
            raise ValueError('LP_PAID_CONTRACT_UNVERIFIED')
    amount = contract.get('total_sell_cents')
    if (not _positive(amount) or body.get('identity') != identity or body.get('provider') != 'liangpiao'
            or body.get('order_id') != row['platform_order_id'] or body.get('target_amount_cents') != amount
            or (receipt is not None and (receipt.get('status') != 'succeeded' or receipt.get('order_id') != row['platform_order_id']
            or receipt.get('amount_cents') != amount)) or body.get('frozen_offer') != json.loads(row['offer'])):
        raise ValueError('LP_PAYMENT_BINDING_MISMATCH')
    option = next((v for v in body['frozen_offer'].get('options', []) if v.get('label') == body.get('option')), {})
    from .customer_channel_settlement import verify_derived_contract
    verify_derived_contract(db, row, contract, option)
    seats = contract.get('seats', [])
    if (contract.get('provider') != 'LIANGPIAO' or type(contract.get('quantity')) is not int or contract.get('quantity') not in range(1, 5)
            or len(seats) != contract['quantity'] or any(not isinstance(s, dict) or not s.get('seatNo') for s in seats)
            or len({s['seatNo'] for s in seats}) != len(seats)
            or option.get('total_price_cents') != amount or option.get('quantity') != len(seats)
            or option.get('quote', {}).get('supplier_contract_reference') != row['contract_reference']):
        raise ValueError('LP_FROZEN_SEATS_INVALID')
    seat_ids = [json.dumps([s.get('rowNo'), s.get('colNo'), str(s.get('areaId', ''))], separators=(',', ':'), ensure_ascii=False) for s in seats]
    if (any(type(s.get(k)) is not int or s[k] < 0 for s in seats for k in ('rowNo', 'colNo'))
            or len(set(seat_ids)) != len(seat_ids) or sorted(option.get('seat_ids', [])) != sorted(seat_ids)
            or sorted(option.get('names', [])) != sorted(s['seatNo'] for s in seats)
            or sorted(body.get('seat_ids', [])) != sorted(seat_ids)):
        raise ValueError('LP_FROZEN_SEATS_MISMATCH')
    show = body['frozen_offer'].get('show') or {}
    if (str(body['frozen_offer'].get('showtime_id')) != str(contract.get('showtime_id'))
            or str(show.get('cinema_id')) != str(contract.get('cinema_id'))
            or show.get('start_time_ms') != _millis(contract['start_time'])):
        raise ValueError('LP_FROZEN_SHOW_MISMATCH')
    return row, contract


def _held(db, row):
    session = db.execute('SELECT human FROM sessions WHERE scope=?', (row['scope'],)).fetchone()
    hold = db.execute('SELECT active FROM order_after_sale WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone()
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='fulfillment_holds'").fetchone():
        requested = db.execute('SELECT active FROM fulfillment_holds WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone()
        if requested and requested[0]:
            return True
    return not session or bool(session[0]) or bool(hold and hold[0])


def _prewrite(db, row, contract, *, refreshing=False):
    if _held(db, row) or not _policy(contract['identity']):
        raise ValueError('LP_PURCHASE_NOT_AUTHORIZED')
    saved = db.execute('SELECT body FROM order_facts WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone()
    facts = json.loads(saved[0]) if saved else {}
    channel = contract['identity']['platform']=='pinduoduo'
    manual = contract.get('manual_paid_contract_id') is not None
    if manual:
        from .customer_manual_paid import fresh_payment
        facts = fresh_payment(db, row, contract)
    elif channel:
        from .customer_channel_payment import fresh_payment
        fresh_payment(db,row,contract)
    elif contract['identity']['platform'] == 'taobao':
        from .customer_taobao_payment import fresh_payment
        fresh_payment(db, row, contract)
    amount_matches = (facts.get('amount_cents') == contract['total_sell_cents'] if manual else
                     (facts.get('payment_policy_verified') is True and facts.get('verified_quote_amount_cents')==contract['total_sell_cents']
                      and facts.get('payment_evidence_id')==row['operation_id']) if channel or contract['identity']['platform'] == 'taobao' else facts.get('amount_cents')==contract['total_sell_cents'])
    from .customer_agent_lp_refresh import required, valid_cap
    needs_refresh = required(db, row, contract, _now())
    if (facts.get('identity') != contract['identity'] or facts.get('order_id') != row['platform_order_id']
            or facts.get('buyer_verified') is not True or facts.get('status') != 2 or facts.get('paid') is not True
            or not amount_matches or facts.get('after_sale_pending')
            or not facts.get('paid_at') or not 0 <= _now() - _millis(facts['paid_at'])
            or not 0 <= _now() - _millis(facts.get('observed_at', '')) < 30000
            or _millis(contract['start_time']) <= _now()
            or (needs_refresh and not refreshing and valid_cap(db, row, contract, _now()) is None)):
        raise ValueError('LP_FRESH_PAYMENT_REQUIRED')


def _purchase_cap(contract, facts):
    estimate = contract.get('supplier_cost_cents')
    if not _positive(estimate):
        raise ValueError('LP_ESTIMATE_REQUIRED')
    bounds = [contract.get('total_sell_cents'), facts.get('amount_cents')]
    for key in ('max_price_cents', 'supplier_ceiling_cents'):
        value = contract.get(key)
        if value is not None:
            bounds.append(value)
    if any(not _positive(v) for v in bounds) or estimate > min(bounds):
        raise ValueError('LP_ESTIMATE_EXCEEDS_BUDGET')
    return estimate


def _supplier_cost(detail):
    actual = getattr(detail, 'settle_amount_fen', None)
    estimated = getattr(detail, 'estimated_settle_fen', None)
    if type(actual) is int and 0 <= actual <= 9007199254740991:
        return dict(supplier_cost_cents=actual, supplier_cost_state='ACTUAL')
    if type(estimated) is int and 0 <= estimated <= 9007199254740991:
        return dict(supplier_cost_cents=estimated, supplier_cost_state='ESTIMATED')
    return dict(supplier_cost_cents=None, supplier_cost_state='UNKNOWN')


def _api():
    from .store import load_credentials
    from integrations.liangpiao.api import LiangPiaoAPI
    from integrations.liangpiao.client import LiangPiaoClient
    credentials = load_credentials() or {}
    if not credentials.get('app_key') or not credentials.get('app_secret'):
        raise ValueError('LP_CREDENTIALS_REQUIRED')
    return LiangPiaoAPI(LiangPiaoClient(credentials['app_key'], credentials['app_secret'], transport=FixedTransport()))


def perform(identity, action, job_id, *, api=None, resolution_id=None):
    root = Path(os.environ.get('AGENT_DATA_DIR', ''))
    if not root.is_absolute() or not (root / 'agent.sqlite').is_file():
        raise ValueError('LP_RUNTIME_DB_REQUIRED')
    with sqlite3.connect(root / 'agent.sqlite', timeout=5) as db:
        db.row_factory = sqlite3.Row
        row, contract = _load(db, identity, job_id)
        if action == 'refresh':
            from .customer_agent_lp_refresh import refresh
            class ReadTransport(FixedTransport):
                paths = ('/api/v1/seat/list', '/api/v1/order/preflight', '/api/v1/order/list')
            if api is None:
                supplier = _api()
                supplier.client.transport = ReadTransport()
            else:
                supplier = api
            return refresh(db, identity, job_id, supplier)
        if action == 'create':
            from .store import load_credentials
            from integrations.liangpiao.api import QuoteParams
            tel = (load_credentials() or {}).get('tel', '')
            if not isinstance(tel, str) or not re.fullmatch(r'1\d{10}', tel):
                raise ValueError('LP_SERVER_PHONE_REQUIRED')
            supplier = api or _api()
            params = contract.get('quote_params') or {}
            quote = QuoteParams(params.get('areaQuoteStrategy', 'AVERAGE'), params.get('invoiceRequired', False))
            _blacklist_policy(identity)
            db.execute('BEGIN IMMEDIATE')
            row, contract = _load(db, identity, job_id)
            _prewrite(db, row, contract)
            if contract.get('manual_paid_contract_id') is not None:
                from .customer_manual_paid import fresh_payment
                facts = fresh_payment(db, row, contract)
            else:
                facts = json.loads(db.execute('SELECT body FROM order_facts WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone()[0])
            try:
                cap = _purchase_cap(contract, facts)
                from .customer_agent_lp_refresh import required, valid_cap
                if required(db, row, contract, _now()):
                    refreshed_cap = valid_cap(db, row, contract, _now())
                    if refreshed_cap is None:
                        raise ValueError('LP_REFRESH_REQUIRED')
                    cap = min(cap, refreshed_cap)
            except ValueError as error:
                return {'status': 'rejected', 'code': str(error)}
            changed = db.execute("UPDATE lp_fulfillments SET attempted_at=?,updated_at=? WHERE id=? AND state='SUBMITTING' AND attempted_at IS NULL", (_now(), _now(), job_id)).rowcount
            if changed != 1:
                raise ValueError('LP_CREATE_ALREADY_ATTEMPTED')
            db.commit()
            # A new refund/human/config hold between the durable intent and HTTP
            # cancels this attempt. The marker is deliberately never reset.
            _blacklist_policy(identity)
            _prewrite(db, row, contract)
            try:
                created = supplier.ch5_create(row['out_no'], contract['showtime_id'], contract['seats'],
                    contract['ticket_mode'], contract['price_mode'], tel, max_price_fen=cap,
                    allow_seat_change=contract.get('allow_seat_change', False), params=quote)
                value = {'status': 'unknown', 'code': 'LP_CREATE_RESPONSE_UNVERIFIED'}
                if (created.order_no and created.seat_count == contract['quantity']
                        and created.status in ('CREATED', 'SUBMITTING', 'TICKETING', 'TICKETED', 'SETTLED')
                        and 0 <= created.freeze_amount_fen <= cap):
                    value = dict(status='accepted', submitted_cap_cents=cap, order_no=created.order_no, out_order_no=row['out_no'],
                                 pickup_link=_pickup_link(getattr(created, 'pickup_url', None)))
            except Exception:
                # Even an upstream error may follow a completed write. No error
                # class authorizes a new attempt or a new merchant order number.
                value = {'status': 'unknown', 'code': 'LP_CREATE_RESULT_UNCONFIRMED'}
            db.execute('UPDATE lp_fulfillments SET native_result=?,updated_at=? WHERE id=?', (json.dumps(value), _now(), job_id))
            return value
        if action == 'poll':
            if not row['supplier_order_no'] or row['attempted_at'] is None:
                raise ValueError('LP_SUPPLIER_ORDER_REQUIRED')
            detail = (api or _api()).ch5_order_detail(row['supplier_order_no'])
            original = [s['seatNo'] for s in contract['seats']]
            names = lambda seats: [str(s.get('seatNo') or s.get('seatName') or '') if isinstance(s, dict) else str(s) for s in seats]
            if (detail.order_no != row['supplier_order_no'] or detail.out_order_no != row['out_no']
                    or detail.show_id != str(contract['showtime_id']) or detail.seat_count != len(original)
                    or sorted(names(detail.seats)) != sorted(original)):
                raise ValueError('LP_SUPPLIER_IDENTITY_MISMATCH')
            if detail.status in ('FAILED', 'REJECTED', 'CANCELLED', 'REFUNDING', 'REFUNDED'):
                return {'status': 'closed', 'code': 'LP_SUPPLIER_' + detail.status}
            if detail.status not in ('TICKETED', 'SETTLED'):
                return dict(status='pending', **_supplier_cost(detail), supplier_status=detail.status, order_no=detail.order_no, pickup_link=_pickup_link(getattr(detail, 'pickup_url', None)))
            actual = names(detail.actual_seats) if detail.actual_seats else original
            if (detail.seat_changed and not detail.actual_seats or len(actual) != len(original)
                    or len(set(actual)) != len(actual) or any(not v or len(v) > 100 for v in actual)
                    or (not contract.get('allow_seat_change', False) and sorted(actual) != sorted(original))):
                raise ValueError('LP_ACTUAL_SEATS_UNVERIFIED')
            images = []
            codes = []
            for ticket in detail.tickets:
                images.append(_ticket_image_url(ticket.get('ticketImage') if isinstance(ticket, dict) else None))
                code = ticket.get('ticketCode') if isinstance(ticket, dict) else None
                if not isinstance(code, str) or not code.strip() or len(code) > 500:
                    raise ValueError('LP_TICKET_CODES_UNVERIFIED')
                codes.extend(v.strip() for v in code.split('|') if v.strip())
            if not 1 <= len(codes) <= 16 or len(set(codes)) != len(codes):
                raise ValueError('LP_TICKET_CODES_UNVERIFIED')
            return dict(status='ticketed', **_supplier_cost(detail), supplier_status=detail.status, ticket_codes=codes, ticket_images=list(dict.fromkeys(images)), actual_seats=actual,
                        seat_changed=sorted(actual) != sorted(original), order_no=detail.order_no,
                        pickup_link=_pickup_link(getattr(detail, 'pickup_url', None)))
        if action in ('render', 'force_render'):
            if action == 'force_render':
                from .customer_agent_resolution import verify_force_render
                verify_force_render(db, identity, row, contract, resolution_id)
            if row['state'] != 'TICKETED' or (action != 'force_render' and _held(db, row)):
                raise ValueError('LP_TICKET_NOT_DELIVERABLE')
            result = json.loads(row['result'] or '{}')
            codes, seats = result.get('ticket_codes', []), result.get('actual_seats', [])
            if result.get('status') != 'ticketed' or not codes or not seats:
                raise ValueError('LP_TICKET_CODES_REQUIRED')
            return {'png': _original_ticket_png(result.get('ticket_images'))}
        raise ValueError('LP_FULFILLMENT_ACTION_REJECTED')


def read_existing(order_no):
    if not isinstance(order_no, str) or not re.fullmatch(r'LP[A-Za-z0-9]{1,80}', order_no):
        raise ValueError('LP_EXISTING_ID_INVALID')
    supplier = _api()
    class DetailOnly(FixedTransport):
        paths = ('/api/v1/order/detail',)
    supplier.client.transport = DetailOnly()
    detail = supplier.ch5_order_detail(order_no)
    if detail.order_no != order_no or detail.status not in ('TICKETED', 'SETTLED'):
        raise ValueError('LP_EXISTING_TICKET_REQUIRED')
    names = [s.get('seatNo') if isinstance(s, dict) else s for s in detail.seats]
    actual = [s.get('seatNo') if isinstance(s, dict) else s for s in (detail.actual_seats or detail.seats)]
    if (detail.seat_changed and not detail.actual_seats or not names or len(names)!=detail.seat_count
            or len(set(names))!=len(names) or sorted(names) != sorted(actual)
            or any(not isinstance(n, str) or not n for n in names+actual)):
        raise ValueError('LP_EXISTING_EXACT_SEATS_REQUIRED')
    return dict(source='operator_existing_ticket',order_no=detail.order_no,out_order_no=detail.out_order_no,
                show_id=detail.show_id,start_time=detail.start_time,seat_count=detail.seat_count,
                seats=names,status=detail.status,**_supplier_cost(detail),observed_at=datetime.now().astimezone().isoformat())
