"""Short-lived supplier read evidence; original sale and purchase intent stay immutable."""
import hashlib
import json


def ensure(db):
    db.execute('''CREATE TABLE IF NOT EXISTS lp_purchase_refresh(
        job_id TEXT PRIMARY KEY,scope TEXT NOT NULL,contract_hash TEXT NOT NULL,
        observed_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,cap_cents INTEGER NOT NULL)''')


def required(db, row, contract, now):
    from .customer_agent_fulfillment import _millis
    if db.execute("SELECT 1 FROM commands WHERE id=? AND scope=? AND type='payment_contract'", (row['operation_id'],row['scope'])).fetchone():
        return True
    if _millis(contract['expires_at']) <= now:
        return True
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_purchase_refresh'").fetchone() and db.execute('SELECT 1 FROM lp_purchase_refresh WHERE job_id=?', (row['id'],)).fetchone():
        return True
    if contract['identity']['platform'] == 'pinduoduo':
        saved = db.execute('SELECT body FROM channel_payment_evidence WHERE id=? AND scope=?', (row['operation_id'], row['scope'])).fetchone()
        return bool(saved and json.loads(saved[0]).get('association_strategy') == 'EXACT_CARD_TERMS')
    return False


def valid_cap(db, row, contract, now):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lp_purchase_refresh'").fetchone():
        return None
    p = db.execute('SELECT * FROM lp_purchase_refresh WHERE job_id=?', (row['id'],)).fetchone()
    if p is None:
        return None
    p = dict(p)
    cap = p['cap_cents']
    bounds = [contract.get(k) for k in ('supplier_cost_cents', 'total_sell_cents', 'max_price_cents', 'supplier_ceiling_cents') if contract.get(k) is not None]
    if (p['scope'] != row['scope'] or p['contract_hash'] != hashlib.sha256(row['contract'].encode()).hexdigest()
            or not 0 <= now - p['observed_at'] < 30000 or not now < p['expires_at'] <= p['observed_at'] + 30000
            or type(cap) is not int or cap <= 0 or not bounds
            or any(type(v) is not int or v <= 0 for v in bounds) or cap > min(bounds)):
        return None
    return cap


def refresh(db, identity, job_id, api):
    from .customer_agent_fulfillment import _load, _prewrite, _now, _millis, _purchase_cap
    from integrations.liangpiao.api import QuoteParams
    ensure(db)
    row, contract = _load(db, identity, job_id)
    def eligible(current):
        return (current['state'] in ('QUEUED', 'PAUSED') and current['attempted_at'] is None
                and current['supplier_order_no'] is None and current['native_result'] is None)
    if not eligible(row):
        raise ValueError('LP_REFRESH_ALREADY_ATTEMPTED')
    _prewrite(db, row, contract, refreshing=True)
    db.commit()  # Never hold a write transaction during supplier reads.
    observed = _now()
    # A missing local attempt is not proof that the seller did not procure
    # manually. Require a complete supplier list before any recovered create.
    total = None
    seen = set()
    seats = sorted(s['seatNo'] for s in contract['seats'])
    for page in range(1, 11):
        data = api.ch5_order_list(page=page, pageSize=100)
        rows = data.get('list') if isinstance(data, dict) else None
        count = data.get('total') if isinstance(data, dict) else None
        if (not isinstance(rows, list) or type(count) is not int or not 0 <= count <= 1000
                or (total is not None and count != total)):
            raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
        total = count
        for item in rows:
            number = item.get('orderNo') if isinstance(item, dict) else None
            if not isinstance(number, str) or not number or number in seen:
                raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
            seen.add(number)
            status = item.get('status')
            closed = status in ('FAILED', 'REJECTED', 'CANCELLED', 'REFUNDED')
            if status not in ('CREATED', 'SUBMITTING', 'TICKETING', 'TICKETED', 'SETTLED', 'REFUNDING', 'FAILED', 'REJECTED', 'CANCELLED', 'REFUNDED'):
                raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
            raw_seats = item.get('seats')
            if not closed and (not isinstance(item.get('showId'), (str, int)) or isinstance(item.get('showId'), bool)
                    or not str(item['showId']) or not isinstance(raw_seats, list) or not raw_seats
                    or any(not isinstance(s, dict) or not isinstance(s.get('seatNo'), str) or not s['seatNo'] for s in raw_seats)):
                raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
            overlaps = isinstance(raw_seats, list) and bool(set(seats).intersection(s.get('seatNo') for s in raw_seats if isinstance(s, dict)))
            same_show = str(item.get('showId')) == str(contract['showtime_id'])
            if same_show and not closed and not overlaps:
                if item.get('seatChanged') is True:
                    actual = item.get('actualSeats')
                    if not isinstance(actual, list) or not actual or any(not isinstance(s, dict) or not isinstance(s.get('seatNo'), str) or not s['seatNo'] for s in actual):
                        raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
                    overlaps = bool(set(seats).intersection(s['seatNo'] for s in actual))
                elif item.get('seatChanged') is not False:
                    raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
            if (item.get('outOrderNo') == row['out_no'] or
                    (same_show and overlaps
                     and not closed)):
                raise ValueError('LP_EXISTING_SUPPLIER_ORDER')
        if len(seen) == total:
            break
        if len(seen) > total or len(rows) != 100:
            raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
    if len(seen) != total:
        raise ValueError('LP_EXISTING_ORDERS_UNVERIFIED')
    seat_map = api.ch4_seat_list(str(contract['showtime_id']))
    for seat in contract['seats']:
        found = [s for s in seat_map.seats if s.get('seatNo') == seat['seatNo']
                 and s.get('rowNo') == seat['rowNo'] and s.get('colNo') == seat['colNo']
                 and str(s.get('areaId', '')) == str(seat.get('areaId', ''))]
        if len(found) != 1 or found[0].get('status') != 'AVAILABLE':
            raise ValueError('LP_REFRESH_EXACT_SEATS_UNAVAILABLE')
    params = contract.get('quote_params') or {}
    result = api.ch5_preflight(str(contract['showtime_id']), contract['seats'], contract['ticket_mode'],
                              contract['price_mode'], params=QuoteParams(params.get('areaQuoteStrategy', 'AVERAGE'), params.get('invoiceRequired', False)))
    cost = result.cost_basis_fen
    if result.available is not True or type(cost) is not int or cost <= 0:
        raise ValueError('LP_REFRESH_PRICE_UNAVAILABLE')
    db.execute('BEGIN IMMEDIATE')
    latest, current = _load(db, identity, job_id)
    if not eligible(latest) or latest['contract'] != row['contract']:
        raise ValueError('LP_REFRESH_INTENT_CHANGED')
    _prewrite(db, latest, current, refreshing=True)
    facts = json.loads(db.execute('SELECT body FROM order_facts WHERE scope=? AND order_id=?', (row['scope'], row['platform_order_id'])).fetchone()[0])
    if cost > _purchase_cap(current, facts):
        raise ValueError('LP_REFRESH_COST_INCREASED')
    expires = min(observed + 30000, _millis(current['start_time']))
    if not observed <= _now() < expires:
        raise ValueError('LP_REFRESH_READ_EXPIRED')
    digest = hashlib.sha256(latest['contract'].encode()).hexdigest()
    db.execute('INSERT INTO lp_purchase_refresh VALUES(?,?,?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET scope=excluded.scope,contract_hash=excluded.contract_hash,observed_at=excluded.observed_at,expires_at=excluded.expires_at,cap_cents=excluded.cap_cents',
               (job_id, row['scope'], digest, observed, expires, cost))
    return dict(status='refreshed', contract_hash=digest, expires_at=expires, cap_cents=cost)
