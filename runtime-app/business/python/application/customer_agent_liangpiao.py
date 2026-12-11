"""Read-only supplier quotation and the original pure domain pricing engine.

No TicketFlow, conversation, legacy quote/order store, or dialogue entrypoint.
Supplier estimates describe our cost; the configured rule fixes the buyer sale.
"""
from copy import deepcopy
from datetime import datetime, timezone, timedelta
import hashlib
import json
import math


def _cents(value, *, positive=False):
    if type(value) is not int or value < (1 if positive else 0) or value > 9007199254740991:
        raise ValueError('LIANGPIAO_INVALID_AMOUNT')
    return value


def _seat_key(value):
    # 座位名末尾“列”与“座”视为同一写法，仅用于匹配，不改变上游返回值。
    return str(value or '').strip().replace('列', '座')


def _fallback(cfg):
    from domain.quote_rules import FALLBACK_LIMIT_YUAN, QUOTE_ESTIMATE, QUOTE_FIXED
    fallback, premium = cfg.fallback_quote, cfg.ticket_premium
    raw = fallback.price_capped
    capped = raw.strip() not in ('不启用限价', 'false', 'False', '') if isinstance(raw, str) else bool(raw)
    limit = float(premium.cap_yuan) if premium.enabled else FALLBACK_LIMIT_YUAN
    if not math.isfinite(limit) or limit < 0:
        raise ValueError('LIANGPIAO_INVALID_LIMIT_CONFIG')
    return dict(fallback_mode=QUOTE_FIXED if fallback.mode == '一口价' else QUOTE_ESTIMATE,
                fallback_capped=capped, fallback_limit_yuan=limit)


def quote_verified(api, identity, recognition, selected_names, *, rule_engine=None, cfg=None):
    """Trust only server-owned provider IDs; derive seats, cost, sale and cap here."""
    from integrations.liangpiao.api import QuoteParams
    from .channel_policy import QUOTE_ONLY, execution_scope
    if rule_engine is None:
        from .customer_agent_pricing import engine
        rule_engine = engine(identity)
    if cfg is None:
        import settings
        cfg = settings.load()
    if isinstance(selected_names, list) and (len(selected_names) > 4 or (type(recognition.get('expected_seat_count')) is int and recognition['expected_seat_count'] > 4)):
        return dict(status='needs_clarification', reason='LIANGPIAO_SEAT_LIMIT', max_seats_per_order=4, requested_quantity=recognition.get('expected_seat_count'))
    if (not isinstance(selected_names, list) or not 1 <= len(selected_names) <= 4
            or any(not isinstance(n, str) or not n or len(n) > 240 for n in selected_names)
            or len(set(selected_names)) != len(selected_names)
            or type(recognition.get('expected_seat_count')) is not int
            or recognition['expected_seat_count'] != len(selected_names)):
        raise ValueError('LIANGPIAO_EXACT_SEATS_REQUIRED')
    if any(not recognition.get(k) for k in ('cinema_id', 'movie_id', 'show_id', 'start_time')):
        raise ValueError('LIANGPIAO_VERIFIED_PROVIDER_ID_REQUIRED')
    try:
        starts = datetime.fromisoformat(recognition['start_time'].replace('Z', '+00:00'))
    except (AttributeError, TypeError, ValueError):
        raise ValueError('LIANGPIAO_VERIFIED_SHOWTIME_REQUIRED') from None
    now = datetime.now(timezone.utc)
    if starts.tzinfo is None or starts <= now:
        raise ValueError('LIANGPIAO_SHOW_ALREADY_STARTED')
    with execution_scope(QUOTE_ONLY):
        # The existing SDK chooses enabled timing modes; no old Agent is entered.
        mode = api.pick_ticket_mode(recognition['start_time'], enabled_tiers=cfg.speed_tiers())
        if mode not in ('STANDARD', 'FAST', 'FLASH'):
            raise ValueError('LIANGPIAO_INVALID_TICKET_MODE')
        if mode == 'STANDARD' and (starts - now).total_seconds() < cfg.showtime_limit.remaining_minutes * 60:
            raise ValueError('LIANGPIAO_SHOWTIME_LIMIT')
        cinema = api.ch4_cinema_detail(recognition['cinema_id'])
        if not isinstance(cinema, dict) or any(str(cinema[k]) != str(recognition['cinema_id']) for k in ('cinemaId',) if k in cinema):
            raise ValueError('LIANGPIAO_CINEMA_IDENTITY_CHANGED')
        cinema_name = cinema.get('cinemaName') or cinema.get('name') or recognition.get('cinema_name') or ''
        brand = cinema.get('brandName') or ''
        movie_name = ''
        if any(r.enabled and r.movie_names and r.channel in ('', 'LIANGPIAO') for r in rule_engine.rules):
            movie = api.ch4_movie_detail(int(recognition['movie_id']))
            movie_id = movie.get('movieId', movie.get('id')) if isinstance(movie, dict) else None
            if movie_id is None or str(movie_id) != str(recognition['movie_id']):
                raise ValueError('LIANGPIAO_MOVIE_IDENTITY_UNVERIFIED')
            movie_name = movie.get('movieName') or movie.get('name')
            if not isinstance(movie_name, str) or not movie_name.strip():
                raise ValueError('LIANGPIAO_MOVIE_IDENTITY_UNVERIFIED')
        hall_name = recognition.get('hall_name') or ''
        hall_lookup_error = ''
        if not hall_name:
            local_start = starts.astimezone(timezone(timedelta(hours=8)))
            # Supplier dates are business dates (08:00 to next 08:00). Check
            # both relevant directory days for older references after midnight.
            dates = list(dict.fromkeys([local_start.date().isoformat(),
                (local_start - timedelta(hours=8)).date().isoformat()]))
            matches = []
            for date in dates:
                try:
                    shows = api.ch4_show_list(recognition['cinema_id'], date, recognition['movie_id'])
                except Exception as exc:
                    # Optional enrichment must not stop a hall-independent
                    # quote. Keep only a safe error type for private evidence.
                    hall_lookup_error = type(exc).__name__
                    continue
                if not isinstance(shows, list):
                    hall_lookup_error = 'INVALID_SHOW_LIST'
                    continue
                for show in shows:
                    if str(show.get('showId')) != str(recognition['show_id']):
                        continue
                    if show.get('movieId') is not None and str(show['movieId']) != str(recognition['movie_id']):
                        raise ValueError('LIANGPIAO_SHOW_IDENTITY_CHANGED')
                    try:
                        actual_start = datetime.fromisoformat(show['startTime'].replace('Z', '+00:00'))
                    except (KeyError, TypeError, ValueError, AttributeError):
                        raise ValueError('LIANGPIAO_SHOW_IDENTITY_CHANGED') from None
                    if actual_start.tzinfo is None or actual_start != starts:
                        raise ValueError('LIANGPIAO_SHOW_IDENTITY_CHANGED')
                    if isinstance(show.get('hallName'), str) and show['hallName']:
                        matches.append(show['hallName'])
            if len(set(matches)) == 1:
                hall_name = matches[0]
            else:
                hall_lookup_error = hall_lookup_error or 'HALL_NOT_UNIQUE'
        seat_map = api.ch4_seat_list(str(recognition['show_id']))
        if type(seat_map.max_seats_per_order) is not int or len(selected_names) > seat_map.max_seats_per_order:
            raise ValueError('LIANGPIAO_SEAT_LIMIT')
        selected, coordinates = [], set()
        areas = {str(a['areaId']) for a in seat_map.areas if a.get('areaId') is not None}
        for name in selected_names:
            wanted = _seat_key(name)
            matches = [s for s in seat_map.seats if _seat_key(s.get('seatNo')) == wanted]
            if not matches:
                raise ValueError('LIANGPIAO_SEAT_NOT_FOUND')
            if len(matches) > 1:
                raise ValueError('LIANGPIAO_SEAT_NOT_UNIQUE')
            seat = matches[0]
            if seat.get('status') != 'AVAILABLE':
                raise ValueError('LIANGPIAO_SEAT_UNAVAILABLE')
            if (type(seat.get('rowNo')) is not int or type(seat.get('colNo')) is not int
                    or seat['rowNo'] < 0 or seat['colNo'] < 0
                    or seat_map.has_areas and str(seat.get('areaId')) not in areas):
                raise ValueError('LIANGPIAO_SEAT_MAPPING_INVALID')
            coordinate = (seat['rowNo'], seat['colNo'], str(seat.get('areaId', '')))
            if coordinate in coordinates:
                raise ValueError('LIANGPIAO_DUPLICATE_PROVIDER_SEAT')
            coordinates.add(coordinate)
            selected.append(deepcopy(seat))
        params = QuoteParams()
        originals = [s.get('originalPriceFen') for s in selected]
        pricing_now = now.astimezone(timezone(timedelta(hours=8))).time()
        def calculate(pre):
            cost = _cents(pre.cost_basis_fen)
            ceiling = _cents(pre.price_ceiling_fen)
            original = sum(originals) if all(type(p) is int and p > 0 for p in originals) else pre.market_amount_fen
            if original is not None:
                _cents(original)
            if not hall_name:
                for rule in rule_engine.rules:
                    if (not rule.enabled or rule.channel not in ('', 'LIANGPIAO')
                            or not (rule.hall_keywords or rule.excluded_hall_keywords)):
                        continue
                    without_hall = deepcopy(rule)
                    without_hall.hall_keywords = []
                    without_hall.excluded_hall_keywords = []
                    if without_hall.matches(now=pricing_now, brand=brand, cinema=cinema_name, movie_name=movie_name,
                            original_price_yuan=original / 100 if original is not None else None,
                            seat_type=rule.seat_type):
                        raise ValueError('LIANGPIAO_SHOW_HALL_UNVERIFIED')
            matched = rule_engine.find_rule(now=pricing_now, brand=brand, cinema=cinema_name, movie_name=movie_name,
                original_price_yuan=original / 100 if original is not None else None,
                channel='LIANGPIAO', hall_name=hall_name, seat_type='UNKNOWN')
            if matched is None and getattr(cfg.fallback_quote, 'enabled', True) is False:
                raise ValueError('LIANGPIAO_FALLBACK_DISABLED')
            quote = rule_engine.quote(estimate_total_fen=cost, seat_count=len(selected), now=pricing_now,
                brand=brand, cinema=cinema_name, movie_name=movie_name, original_total_fen=original,
                channel='LIANGPIAO', hall_name=hall_name,
                cost_ceiling_fen=ceiling, **_fallback(cfg))
            return quote, cost, ceiling, matched
        preflight_mode = 'LIMIT'
        pre = api.ch5_preflight(str(recognition['show_id']), selected, mode, preflight_mode, params=params)
        if pre.available is not True:
            return dict(status='unavailable', provider='LIANGPIAO', reason='SUPPLIER_UNAVAILABLE')
        quote, cost, ceiling, matched_rule = calculate(pre)
        if quote.price_mode == 'FIXED':
            preflight_mode = 'FIXED'
            pre = api.ch5_preflight(str(recognition['show_id']), selected, mode, preflight_mode, params=params)
            if pre.available is not True:
                return dict(status='unavailable', provider='LIANGPIAO', reason='SUPPLIER_FIXED_UNAVAILABLE')
            quote, cost, ceiling, matched_rule = calculate(pre)
            if quote.price_mode != preflight_mode:
                return dict(status='unavailable', provider='LIANGPIAO', reason='LIANGPIAO_RULE_MODE_CHANGED_REQUERY')
        total = _cents(quote.total_price_fen, positive=True)
        if quote.seat_count != len(selected) or quote.price_mode not in ('FIXED', 'LIMIT'):
            raise ValueError('LIANGPIAO_RULE_RESULT_INVALID')
        if quote.max_price_fen is not None:
            _cents(quote.max_price_fen, positive=True)
        ttl = cfg.recognize_quote.quote_ttl_minutes
        if type(ttl) not in (int, float) or not math.isfinite(ttl) or ttl <= 0:
            raise ValueError('LIANGPIAO_INVALID_QUOTE_TTL')
        expires = min(starts, now + timedelta(minutes=ttl)).isoformat()
        contract = dict(version=1, provider='LIANGPIAO', identity=deepcopy(identity),
            cinema_id=str(recognition['cinema_id']), movie_id=str(recognition['movie_id']),
            showtime_id=str(recognition['show_id']), start_time=starts.isoformat(),
            hall_name=hall_name,
            hall_lookup_error=hall_lookup_error,
            seats=[{k: s[k] for k in ('seatNo', 'rowNo', 'colNo', 'areaId') if k in s} for s in selected],
            quantity=len(selected), total_sell_cents=total,
            supplier_cost_cents=cost, supplier_ceiling_cents=ceiling,
            pricing_cost_cents=quote.cost_total_fen, pricing_cost_basis=quote.cost_basis,
            allow_rounding_below_cost=bool(matched_rule and matched_rule.allow_rounding_below_cost),
            supplier_cost_estimated=bool(pre.cost_basis_is_estimate),
            operational_params_source='original_business_settings',
            preflight_price_mode=preflight_mode, price_mode=quote.price_mode,
            rule_max_price_cents=quote.max_price_fen, max_price_cents=min(cost, quote.max_price_fen) if quote.max_price_fen is not None else cost,
            ticket_mode=mode, quote_params=params.to_fields(),
            allow_seat_change=bool(cfg.ticket_release.allow_seat_change),
            pricing_rule_id=quote.pricing_rule_id or quote.rule_name,
            pricing_rule_name=quote.rule_name, rule_matched=matched_rule is not None,
            pricing_rule_revision=quote.pricing_rule_revision,
            expires_at=expires)
        digest = hashlib.sha256(json.dumps(contract, sort_keys=True, ensure_ascii=False,
            separators=(',', ':'), allow_nan=False).encode()).hexdigest()
        return dict(status='quoted', provider='LIANGPIAO', sale_price_final=True,
            quantity=len(selected), unit_price_cents=total // len(selected) if total % len(selected) == 0 else None,
            unit_price_basis='per_ticket' if total % len(selected) == 0 else 'total_allocation',
            total_price_cents=total, expires_at=expires,
            verified_hall_name=hall_name,
            pricing_rule_id=contract['pricing_rule_id'], pricing_rule_name=contract['pricing_rule_name'],
            rule_matched=contract['rule_matched'], pricing_rule_revision=contract['pricing_rule_revision'],
            supplier_cost_estimated=contract['supplier_cost_estimated'],
            estimated=contract['supplier_cost_estimated'], selected_seats=selected,
            supplier_contract=contract, supplier_contract_hash=digest,
            business_owner='runtime_original_domain_rules', inquiry_only=True, orders_created=0)
