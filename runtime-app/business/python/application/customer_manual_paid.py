"""Read-only verification of human terms and original platform payment.

No card delivery, repricing receipt, supplier call or database write is synthesized.
The immutable original proof and fresh native proof are independently checked.
"""
from datetime import datetime
import hashlib
import json
import math
import re
import sqlite3
import time
import unicodedata


def need(value: object) -> None:
    if not value:
        raise ValueError('MANUAL_PAID_EVIDENCE_INVALID')


def millis(value: object) -> float:
    need(isinstance(value, str))
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    need(parsed.tzinfo is not None)
    return parsed.timestamp() * 1000


def canonical_hash(value: object) -> str:
    def numbers(item):
        if isinstance(item, float):
            need(math.isfinite(item))
            return int(item) if item.is_integer() else item
        if isinstance(item, list):
            return [numbers(v) for v in item]
        if isinstance(item, dict):
            return {k: numbers(v) for k, v in item.items()}
        return item
    return hashlib.sha256(json.dumps(numbers(value), sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':'), allow_nan=False).encode()).hexdigest()


def _positive(value: object) -> bool:
    return type(value) is int and 0 < value <= 1_000_000_000


def _json_row(db: sqlite3.Connection, sql: str, args: tuple) -> dict:
    row = db.execute(sql, args).fetchone()
    need(row is not None)
    value = json.loads(row[0])
    need(isinstance(value, dict))
    return value


def parse_payment(identity: dict, input_value: dict) -> dict:
    """Parse authenticated raw platform facts without trusting projected paid flags."""
    raw, observed = input_value.get('raw'), millis(input_value.get('observed_at'))
    need(isinstance(raw, dict))
    platform = identity['platform']
    if platform == 'xianyu':
        need(raw.get('orderReadContract') == 3 and raw.get('buyerVerified') is True
             and raw.get('buyerIdSource') == 'im.getSessionByOrder.peerUnb'
             and raw.get('buyerIdentityStatus') in ('matched_order_session', 'matched_expected')
             and raw.get('sessionLookup') == 'found' and raw.get('grouponPending') is False
             and raw.get('orderStatus') == 2 and not raw.get('after_sale_pending')
             and raw.get('observedAt') == input_value['observed_at'])
        for key, native in [('tenant_id', 'tenantId'), ('shop_id', 'accountUnb'),
                            ('buyer_id', 'buyerId'), ('chat_id', 'chatId')]:
            need(str(raw.get(native)) == identity[key])
        value = raw.get('payment')
        need(type(value) in (int, str) and re.fullmatch(r'[0-9]{1,12}', str(value)))
        order, amount = raw.get('orderId'), int(value)
        created, paid = millis(raw.get('createdTime')), millis(raw.get('payTime'))
    elif platform == 'pinduoduo':
        from .customer_channel_order_facts import parse_order
        # The original note remains immutable. It is not a card reference in this path.
        facts = parse_order({**raw, 'note': ''}, allow_missing_quote=True)
        need(facts['shop_id'] == identity['shop_id'] and facts['buyer_id'] == identity['buyer_id']
             and identity['chat_id'] == 'buyer:' + facts['buyer_id']
             and facts['payment_state'] == 'PAID' and facts['shipping_state'] == 'UNSHIPPED'
             and facts['after_sale_state'] == 'NONE')
        order, amount = facts['platform_order_id'], facts['actual_paid_fen']
        created, paid = facts['placed_at'] * 1000, facts['paid_at'] * 1000
    elif platform == 'taobao':
        from .customer_taobao_payment import _parse
        binding = raw.get('binding') or {}
        need(binding.get('enabled') is True
             and all(binding.get(k) == identity[k] for k in ('platform', 'tenant_id', 'shop_id'))
             and isinstance(binding.get('allowed_buyer_ids'), list)
             and any(v in ('*', identity['buyer_id']) for v in binding['allowed_buyer_ids']))
        native = raw.get('order_read') or {}
        expected_chat = ('buyer:' + identity['buyer_id'] if binding.get('chat_identity_mode') == 'buyer_scoped'
                         else (native.get('native_scope') or {}).get('conversation_id'))
        need(identity['chat_id'] == expected_chat)
        facts = _parse(identity, native, raw.get('order_top'), input_value['observed_at'], readonly=True,
                       allow_missing_quote=True)
        need(facts['status'] == 'WAIT_SELLER_SEND_GOODS' and not facts['after_sale_pending'])
        order, amount = facts['order_id'], facts['amount_cents']
        created, paid = facts['created_at'], facts['paid_at']
    else:
        need(False)
    need(isinstance(order, str) and order and _positive(amount)
         and paid is not None and 0 < created <= paid <= observed + 2000)
    return dict(order_id=order, amount_cents=amount, created_at=created,
                paid_at=paid, observed_at=observed)


def manual_price(text: object, quantity: int) -> int | None:
    if not isinstance(text, str):
        return None
    value = unicodedata.normalize('NFKC', text).strip()
    match = re.fullmatch(r'(?:(\d)张\s*)?(?:(共|一共|总价)\s*)?(\d{1,5})(?:\.(\d{1,2}))?\s*(?:元|块)?\s*(每张|一张|/张)?[。！!]*', value)
    if (not match or type(quantity) is not int or not 1 <= quantity <= 4
            or match[1] and int(match[1]) != quantity or match[2] and match[5]
            or not match[2] and not match[5] and quantity != 1):
        return None
    amount = int(match[3]) * 100 + int((match[4] or '').ljust(2, '0'))
    return (amount * quantity if match[5] else amount) if amount > 0 else None


def _name(value: object) -> str:
    need(isinstance(value, str) and value.strip())
    return re.sub(r'[\s_（）()《》]', '', unicodedata.normalize('NFKC', value))


def verify_terms(record: dict, original: dict, facts: dict) -> None:
    terms, evidence = record['terms'], record['terms_evidence']
    identity = record['identity']
    history, image = evidence['conversation_observation'], evidence['task_image']
    request, recognition = evidence['request'], evidence['recognition']
    rows = history.get('messages')
    need(history.get('status') == 'verified' and history.get('task_id') == terms['task_id']
         and isinstance(rows, list) and 0 < len(rows) < 100
         and canonical_hash(rows) == terms.get('history_sha256')
         and terms.get('identity') == identity and terms.get('kind') == 'manual_paid_terms'
         and terms.get('price_change_executed') is False)
    source = history.get('source')
    need(not source if identity['platform'] == 'xianyu' else source == {
        'pinduoduo': 'pdd_official_partial', 'taobao': 'taobao_official_partial'}[identity['platform']])
    captured = millis(history['captured_at'])
    need(abs(captured - facts['observed_at']) <= 30000)
    ids = [row.get('message_id') for row in rows]
    need(all(isinstance(v, str) and v for v in ids) and len(set(ids)) == len(ids))
    need(all(0 < millis(row['sent_at']) <= captured + 2000 for row in rows))
    ordered = sorted(rows, key=lambda row: millis(row['sent_at']))
    picture = next((row for row in ordered if row['message_id'] == terms['image_message_id']), None)
    need(picture is not None and picture.get('type') == 'image' and picture.get('sender') == 'buyer'
         and picture.get('direction') == 'inbound' and image.get('task_id') == terms['task_id']
         and image.get('message_id') == picture['message_id'] and millis(picture['sent_at']) >= terms['epoch'])
    need(recognition.get('provider') == 'liangpiao_original' and recognition.get('match_level') == 'EXACT'
         and (recognition.get('ocr') or {}).get('isSeatSelection') is True
         and any(e.get('task_id') == terms['task_id'] and e.get('message_id') == picture['message_id']
                 and e.get('kind') == 'liangpiao' and e.get('status') == 'success'
                 and (e.get('result') or {}).get('recognize_id') == recognition.get('recognize_id')
                 for e in evidence['extractions']))
    quantity, names = terms.get('quantity'), terms.get('names')
    need(type(quantity) is int and 1 <= quantity <= 4 and isinstance(names, list)
         and len(names) == quantity and len(set(names)) == quantity
         and request.get('quantity') == quantity and sorted(request.get('selected_seats', [])) == sorted(names))
    for selected in (recognition.get('seats'), recognition['ocr'].get('seat')):
        need(isinstance(selected, list))
        parsed = [str(s.get('seatName') or s.get('seatNo') or '').strip().replace('列', '座') for s in selected]
        need(all(re.fullmatch(r'\d{1,3}排\d{1,3}座', s) for s in parsed) and sorted(parsed) == sorted(names))
    scene = terms['scene']
    need(str(original['cinema_id']) == scene['cinema_id'] == str(recognition['cinema']['id'])
         and str(original['movie_id']) == scene['movie_id'] == str(recognition['movie']['id'])
         and str(original['showtime_id']) == scene['showtime_id'] == str(recognition['show']['id'])
         and millis(original['start_time']) == scene['start_time_ms'] == millis(recognition['show']['start_time'])
         and millis(request['date'] + 'T' + request['time'] + ':00+08:00') == scene['start_time_ms']
         and _name(request['cinema_name']) == _name(recognition['cinema']['name']) == _name(scene['cinema_name'])
         and _name(request['movie']) == _name(recognition['movie']['name']) == _name(scene['movie_name'])
         and original['quantity'] == quantity and sorted(s['seatNo'] for s in original['seats']) == sorted(names))
    after = [row for row in ordered if millis(row['sent_at']) >= millis(picture['sent_at'])
             and row['message_id'] != picture['message_id']]
    prices = [row for row in after if row.get('direction') == 'outbound' and row.get('sender') == 'human_or_other'
              and row.get('type') == 'text' and not row['message_id'].startswith('local-')
              and millis(row['sent_at']) <= facts['paid_at'] and manual_price(row.get('text'), quantity) is not None]
    need(prices and prices[-1]['message_id'] == terms['human_message_id']
         and prices[-1]['text'] == terms['human_text'] and prices[-1]['sent_at'] == terms['human_at']
         and manual_price(prices[-1]['text'], quantity) == facts['amount_cents'] == terms['amount_cents']
         and millis(prices[-1]['sent_at']) >= terms['epoch'])
    for row in after:
        if row.get('direction') == 'outbound' and row.get('sender') == 'human_or_other':
            if row.get('type') == 'image':
                images = row.get('images') or []
                url = images[0] if images and isinstance(images[0], str) else images[0].get('url') if images else None
                need(any(p.get('task_id') == terms['task_id'] and p.get('message_id') == row['message_id']
                         and p.get('kind') == 'checkout_guide' and p.get('status') == 'verified'
                         and p.get('source') == 'official_image_read' and isinstance(url, str) and url.startswith('https://')
                         and p.get('image_url') == url and isinstance(p.get('image_sha256'), str)
                         and re.fullmatch(r'[a-f0-9]{64}', p['image_sha256'])
                         for p in evidence.get('manual_paid_image_reviews', [])))
            need(not re.search(r'已出票|已发货|已取票|锁座成功|出票成功|取票码', row.get('text', '')))
            if millis(row['sent_at']) > millis(prices[-1]['sent_at']):
                need(not re.search(r'换(?:场|座|影院|电影|时间|日期)|改(?:成|到)|\d+排|\d+(?:\.\d+)?\s*(?:元|块|每张)', row.get('text', '')))
        if row.get('direction') != 'inbound' or row.get('sender') != 'buyer':
            continue
        if row.get('type') == 'other' and row.get('order_id') == record['order_id']:
            continue
        need(row.get('type') == 'text' and not re.search(
            r'退款|退票|取消|不要了|不买了|换(?:场|座|影院|电影|时间|日期)|改(?:成|到)|\d+排|\d+[:：点]\d*|\d+月\d+|明天|后天', row.get('text', '')))
        counts = re.findall(r'([一二两三四五六七八九十\d]+)\s*张', row.get('text', ''))
        numbers = {'一': 1, '二': 2, '两': 2, '三': 3, '四': 4}
        need(all((int(n) if n.isascii() and n.isdigit() else numbers.get(n)) == quantity for n in counts))
    orders = {row['order_id'] for row in after if row.get('direction') == 'inbound' and row.get('order_id')}
    need(orders <= {record['order_id']} and (identity['platform'] != 'xianyu' or len(orders) == 1))


def payment_body(db: sqlite3.Connection, row: dict, identity: dict) -> tuple[dict, dict, dict]:
    record = _json_row(db, 'SELECT body FROM manual_paid_contracts WHERE id=? AND scope=? AND order_id=?',
                       (row['operation_id'], row['scope'], row['platform_order_id']))
    need(record.get('version') == 1 and record.get('identity') == identity and record.get('order_id') == row['platform_order_id'])
    expected_id = 'manual-paid:' + canonical_hash([identity[k] for k in ('platform', 'tenant_id', 'shop_id')] + [row['platform_order_id']])
    need(row['operation_id'] == expected_id)
    command = db.execute("SELECT body,receipt,event_id FROM commands WHERE id=? AND scope=? AND type='payment_contract' AND status='succeeded'",
                         (expected_id, row['scope'])).fetchone()
    need(command is not None)
    body, receipt = json.loads(command[0]), json.loads(command[1])
    need(canonical_hash(body) == record['operation_sha256'] and canonical_hash(receipt) == record['receipt_sha256']
         and command[2] == record['event_id'] and body.get('association_kind') == 'verified_manual_paid_terms'
         and body.get('manual_paid_contract_id') == expected_id)
    source = _json_row(db, 'SELECT body FROM events WHERE id=? AND scope=?', (record['event_id'], row['scope']))
    need(canonical_hash(source) == record['source_sha256'] and source.get('identity') == identity
         and source.get('message', {}).get('order_id') == row['platform_order_id'])
    original = _json_row(db, "SELECT body FROM references_store WHERE id=? AND scope=? AND kind='liangpiao_supplier_contract'",
                         (record['original_contract_reference'], row['scope']))
    contract = json.loads(row['contract'])
    need(canonical_hash(original) == record['original_contract_sha256'] and original.get('identity') == identity
         and contract == {**original, 'total_sell_cents': body['target_amount_cents'], 'allow_seat_change': False,
                          'manual_pricing_base_reference': record['original_contract_reference'], 'manual_paid_contract_id': expected_id}
         and row['contract_reference'] == record['contract_reference'])
    facts = parse_payment(identity, record['original_payment_raw'])
    payment = record['payment']
    need(facts['order_id'] == row['platform_order_id'] and facts['amount_cents'] == body['target_amount_cents']
         and body.get('payment_evidence') == payment and payment.get('identity') == identity
         and payment.get('buyer_verified') is True and payment.get('paid') is True and payment.get('status') == 2
         and not payment.get('after_sale_pending') and not payment.get('unpaid')
         and payment.get('order_id') == facts['order_id'] and payment.get('amount_cents') == facts['amount_cents']
         and all(millis(payment[k]) == facts[k] for k in ('created_at', 'paid_at', 'observed_at'))
         and receipt.get('status') == 'succeeded' and receipt.get('kind') == 'verified_platform_payment'
         and receipt.get('price_change_executed') is False and receipt.get('order_id') == facts['order_id']
         and receipt.get('amount_cents') == facts['amount_cents']
         and receipt.get('paid_at') == payment['paid_at'] and receipt.get('observed_at') == payment['observed_at'])
    epoch = db.execute('SELECT epoch FROM manual_paid_activation WHERE id=1').fetchone()
    need(epoch is not None and epoch[0] == record['terms']['epoch'] and facts['created_at'] >= epoch[0]
         and facts['observed_at'] <= time.time() * 1000 + 2000
         and _positive(original.get('supplier_cost_cents')) and original['supplier_cost_cents'] <= facts['amount_cents']
         and _positive(original.get('pricing_cost_cents')) and original['pricing_cost_cents'] <= facts['amount_cents']
         and body.get('frozen_offer', {}).get('status') == 'manual_paid_contract')
    verify_terms(record, original, facts)
    link = db.execute('SELECT operation_id FROM order_links WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone()
    need(link is not None and link[0] == expected_id)
    return body, facts, receipt


def fresh_payment(db: sqlite3.Connection, row: dict, contract: dict) -> dict:
    _, original, _ = payment_body(db, row, contract['identity'])
    record = _json_row(db, 'SELECT body FROM manual_paid_contracts WHERE id=? AND scope=?', (row['operation_id'], row['scope']))
    session = db.execute('SELECT human,state FROM sessions WHERE scope=?', (row['scope'],)).fetchone()
    need(session is not None and not session['human'])
    state = json.loads(session['state'])
    need(state.get('task_id') == record['terms']['task_id']
         and state.get('requirement_version') == record['terms']['requirement_version']
         and not state.get('after_sale_context') and not state.get('order_review')
         and not (state.get('after_sale') or {}).get('active'))
    need(not any((state.get(key) or {}).get('status') == 'verified'
                 for key in ('manual_ticket_context', 'manual_ticket_observation')))
    probes = [state.get('price_probe'), *(state.get('probe_history') or [])]
    need(not any(isinstance(p, dict) and p.get('status') not in
                 ('failed', 'cancelled', 'released', 'not_started', 'not_submitted', 'resolved') for p in probes))
    saved = db.execute('SELECT body,raw FROM manual_paid_observations WHERE scope=? AND order_id=?',
                       (row['scope'], row['platform_order_id'])).fetchone()
    need(saved is not None)
    latest = parse_payment(contract['identity'], json.loads(saved[1]))
    projected = json.loads(saved[0])
    need(all(latest[k] == original[k] for k in ('order_id', 'amount_cents', 'created_at', 'paid_at'))
         and -2000 <= time.time() * 1000 - latest['observed_at'] < 30000
         and projected.get('status') == 2 and projected.get('paid') is True
         and projected.get('identity') == contract['identity'] and not projected.get('after_sale_pending'))
    from .customer_agent_settings import read_config
    config = read_config(contract['identity'])
    platform = contract['identity']['platform']
    if platform != 'xianyu':
        key = 'taobao_trade_epoch' if platform == 'taobao' else 'channel_fulfillment_epoch'
        need(config.get(key) == record['platform_epoch'] and original['created_at'] >= millis(record['platform_epoch']))
    if platform == 'taobao':
        need(config.get('trade_capabilities', {}).get('automatic_purchase') is True)
    if platform == 'xianyu' and contract['identity']['tenant_id'] == '107' and contract['identity']['shop_id'] == '3341827408':
        key = json.dumps([contract['identity'][k] for k in ('platform', 'tenant_id', 'shop_id')], separators=(',', ':'))
        active = db.execute('SELECT epoch FROM fulfillment_activation WHERE shop=?', (key,)).fetchone()
        need(active is not None and active[0] == record['platform_epoch'] and original['created_at'] >= active[0])
    peers = db.execute("SELECT scope FROM sessions WHERE json_extract(identity,'$.platform')=? AND json_extract(identity,'$.tenant_id')=? AND json_extract(identity,'$.shop_id')=? AND scope!=?",
                       tuple(contract['identity'][k] for k in ('platform', 'tenant_id', 'shop_id')) + (row['scope'],)).fetchall()
    for peer in peers:
        need(not db.execute('SELECT 1 FROM order_links WHERE scope=? AND order_id=?', (peer[0], row['platform_order_id'])).fetchone())
        for table in ('lp_fulfillments', 'manual_supplier_bindings', 'issuance_bindings'):
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone():
                continue
            columns = {v[1] for v in db.execute(f'PRAGMA table_info({table})')}
            if 'platform_order_id' in columns:
                need(not db.execute(f'SELECT 1 FROM {table} WHERE scope=? AND platform_order_id=?', (peer[0], row['platform_order_id'])).fetchone())
            if 'contract' in columns:
                need(not db.execute(f"SELECT 1 FROM {table} WHERE scope=? AND json_extract(contract,'$.platform_order_id')=?", (peer[0], row['platform_order_id'])).fetchone())
    for table in ('order_facts', 'manual_order_observations'):
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            other = db.execute(f'SELECT body FROM {table} WHERE scope=? AND order_id=?',
                               (row['scope'], row['platform_order_id'])).fetchone()
            if other:
                value = json.loads(other[0])
                need(not value.get('after_sale_pending') and value.get('status') not in (3, 4, 5, 6))
    for table in ('issuance_bindings', 'manual_supplier_bindings'):
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
            continue
        columns = {v[1] for v in db.execute(f'PRAGMA table_info({table})')}
        if 'platform_order_id' in columns:
            need(not db.execute(f'SELECT 1 FROM {table} WHERE scope=? AND platform_order_id=?',
                                (row['scope'], row['platform_order_id'])).fetchone())
        if 'contract' in columns:
            need(not db.execute(f"SELECT 1 FROM {table} WHERE scope=? AND json_extract(contract,'$.platform_order_id')=?",
                                (row['scope'], row['platform_order_id'])).fetchone())
    need(not db.execute('SELECT 1 FROM lp_fulfillments WHERE scope=? AND platform_order_id=? AND id!=?',
                        (row['scope'], row['platform_order_id'], row['id'])).fetchone())
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='taobao_trade_commands'").fetchone():
        need(not db.execute("SELECT 1 FROM taobao_trade_commands WHERE scope=? AND order_id=? AND status IN ('pending','running','unknown','succeeded')",
                            (row['scope'], row['platform_order_id'])).fetchone())
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='taobao_paid_orders'").fetchone():
        need(not db.execute('SELECT 1 FROM taobao_paid_orders WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone())
    for command in db.execute("SELECT id,type,body,status FROM commands WHERE scope=? AND id!=? AND status IN ('pending','running','unknown','succeeded')", (row['scope'], row['operation_id'])):
        body = json.loads(command['body'])
        if body.get('lp_job_id') == row['id']:
            continue
        need(not (body.get('order_id') == row['platform_order_id'] and command['type'] in ('reprice', 'payment_contract', 'ship'))
             and not (command['status'] == 'unknown' and command['type'] in ('reprice', 'payment_contract', 'ship', 'image')))
    return {**projected, 'amount_cents': latest['amount_cents'], 'paid_at': record['payment']['paid_at']}
