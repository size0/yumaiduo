"""Price verified Wanda seats with the shop's saved pure pricing engine."""
from dataclasses import asdict
from collections import Counter
from datetime import datetime, time, timedelta, timezone
import re

from domain import quote_rules as qr
from .customer_agent_pricing import read_config, _rules, _scope


def _new_context(identity, args):
    movie_name = args.get('movie_name', '')
    if not isinstance(movie_name, str) or len(movie_name) > 240:
        raise ValueError('WANDA_PRICING_MOVIE_INVALID')
    config = read_config(identity)
    return dict(scope=_scope(identity), revision=config['revision'],
                rules=[r for r in config['rules'] if r.get('channel', '') in ('', 'WANDA')],
                at=datetime.now(timezone(timedelta(hours=8))).time().isoformat(),
                cinema=args.get('cinema', ''), hall_name=args.get('hall_name', ''),
                movie_name=movie_name)


def _match(engine, context, original, count, seat_type):
    return engine.find_rule(now=time.fromisoformat(context['at']), brand='万达影城',
                            cinema=context['cinema'], channel='WANDA', hall_name=context['hall_name'],
                            movie_name=context.get('movie_name', ''),
                            seat_type=seat_type, original_price_yuan=original * count / 100 if original else None)


def friday_context(identity, args):
    seats = args.get('seats')
    if not isinstance(seats, list) or not 1 <= len(seats) <= 6:
        raise ValueError('WANDA_PRICING_SEATS_REQUIRED')
    context = _new_context(identity, args)
    engine = qr.QuoteRuleEngine(_rules(context['rules'], allow_no_enabled=True))
    groups = Counter()
    for seat in seats:
        if seat.get('price_basis') not in (None, '', 'official_original_probe', 'official_original_readonly'):
            raise ValueError('WANDA_PRICING_BASIS_INVALID')
        original, seat_type = seat.get('official_price_cents'), seat.get('seat_type')
        if original is not None and (type(original) is not int or not 0 < original <= 100000000):
            raise ValueError('WANDA_PRICING_INPUT_INVALID')
        if seat_type not in ('MEMBER', 'NON_MEMBER', 'UNKNOWN'):
            raise ValueError('WANDA_PRICING_INPUT_INVALID')
        groups[original, seat_type] += 1
    # The supplier applies one offer to the full selection. Don't mix plans
    # across groups or apply a Friday offer to an unresolved seat category.
    enabled = all(original is not None and seat_type != 'UNKNOWN'
                  and bool((rule := _match(engine, context, original, count, seat_type))
                           and rule.allow_friday_member_offer and rule.quote_mode != qr.QUOTE_WPLUS_DIRECT)
                  for (original, seat_type), count in groups.items())
    context['friday_member_offer_enabled'] = enabled
    return dict(friday_member_offer_enabled=enabled, context=context)


def price_verified(identity, args):
    seats = args.get('seats')
    if not isinstance(seats, list) or not 1 <= len(seats) <= 6:
        raise ValueError('WANDA_PRICING_SEATS_REQUIRED')
    if len({s.get('seat_id') for s in seats}) != len(seats):
        raise ValueError('WANDA_PRICING_DUPLICATE_SEAT')
    supplied_context = args.get('context')
    if 'context_frozen' in args and type(args['context_frozen']) is not bool:
        raise ValueError('WANDA_PRICING_CONTEXT_INVALID')
    frozen = supplied_context if args.get('context_frozen', True) else None
    if supplied_context:
        if supplied_context.get('scope') != _scope(identity):
            raise ValueError('WANDA_PRICING_SCOPE_CHANGED')
        context = supplied_context
    else:
        context = _new_context(identity, args)
    if args.get('friday_member_offer_used') is True and context.get('friday_member_offer_enabled') is not True:
        raise ValueError('WANDA_FRIDAY_OFFER_NOT_ENABLED')
    rules = _rules(context['rules'], allow_no_enabled=True)
    engine = qr.QuoteRuleEngine(rules, rule_id='customer-agent-wanda', revision=context['revision'])
    now = time.fromisoformat(context['at'])
    groups = {}
    for seat in seats:
        if seat.get('price_basis') not in (None, '', 'official_original_probe', 'official_original_readonly'):
            raise ValueError('WANDA_PRICING_BASIS_INVALID')
        cost, original = seat.get('raw_unit_price_cents'), seat.get('official_price_cents')
        if (not isinstance(seat.get('seat_id'), str) or not seat['seat_id']
                or type(cost) is not int or not 0 < cost <= 100000000
                or original is not None and (type(original) is not int or not 0 < original <= 100000000)
                or seat.get('seat_type') not in ('MEMBER', 'NON_MEMBER', 'UNKNOWN')):
            raise ValueError('WANDA_PRICING_INPUT_INVALID')
        original_probe = seat.get('price_basis') == 'official_original_probe'
        original_read = seat.get('price_basis') == 'official_original_readonly'
        if (original_probe or original_read) and (original is None or cost != original):
            raise ValueError('WANDA_ORIGINAL_PROBE_PRICE_UNVERIFIED')
        if original_read and re.search(r'VIP|贵宾|尊享|躺', context['hall_name'], re.IGNORECASE):
            raise ValueError('WANDA_HALL_PRICING_REQUIRED')
        basis = 'read' if original_read else 'probe' if original_probe else ''
        groups.setdefault((cost, original, seat['seat_type'], basis), []).append(seat)
    original_probe_ids = sorted(s['seat_id'] for s in seats if s.get('price_basis') == 'official_original_probe')
    if frozen and frozen.get('original_probe_seats', []) != original_probe_ids:
        raise ValueError('WANDA_ORIGINAL_PROBE_POLICY_CHANGED')
    original_reads = {s['seat_id']: s['official_price_cents'] for s in seats if s.get('price_basis') == 'official_original_readonly'}
    if original_reads and len(original_reads) != len(seats):
        raise ValueError('WANDA_ORIGINAL_READ_MIXED_BASIS')
    if frozen and (frozen.get('original_read_prices', {}) != original_reads
                   or original_reads and frozen.get('original_read_percent') != 93):
        raise ValueError('WANDA_ORIGINAL_READ_POLICY_CHANGED')
    frozen_rule_prices = frozen.get('original_read_rule_prices', {}) if frozen else {}
    if (not isinstance(frozen_rule_prices, dict)
            or any(type(value) is not int or original_reads.get(key) != value
                   for key, value in frozen_rule_prices.items())):
        raise ValueError('WANDA_ORIGINAL_READ_POLICY_CHANGED')
    rule_original_prices = {}
    # Historical offers predate the explicit percentage and used 90%.
    original_probe_percent = context.get('original_probe_percent', 90) if frozen else 93
    if original_probe_ids and (type(original_probe_percent) is not int or original_probe_percent not in (90, 93)):
        raise ValueError('WANDA_ORIGINAL_PROBE_POLICY_CHANGED')
    lines, results, matched = {}, [], []
    below_cost_permissions = []
    for (cost, original, seat_type, original_basis), group in groups.items():
        count = len(group)
        rule = _match(engine, context, original, count, seat_type)
        if rule and rule.quote_mode == qr.QUOTE_WPLUS_DIRECT:
            if original_basis or args.get('friday_member_offer_used') is True or any(s.get('ordinary_member_verified') is not True for s in group):
                raise ValueError('WANDA_REGULAR_MEMBER_PRICE_UNVERIFIED')
            for seat in group:
                lines[seat['seat_id']] = dict(seat_id=seat['seat_id'], unit_price_cents=cost)
            matched.append(rule.name)
            below_cost_permissions.append(False)
            results.append(dict(policy='wanda_regular_member_direct_v1', unit_price_fen=cost, total_price_fen=cost * count, seat_count=count))
            continue
        if original_basis:
            # Explicit saved 100% original-price rules precede the legacy 93%
            # fallback. Preserve historical offers which lack this marker.
            direct_original = (original_basis == 'read' and rule is not None
                and rule.original_discount_bps == 10000
                and (not frozen or all(frozen_rule_prices.get(s['seat_id']) == original for s in group)))
            if direct_original:
                if (rule.minimum_price_fen > original or (rule.fixed_cost_fen or 0) > original
                        or rule.adjust != qr.ADJUST_NONE or rule.rounding_fen != 1):
                    raise ValueError('WANDA_ORIGINAL_PRICE_RULE_CONFLICT')
                for seat in group:
                    lines[seat['seat_id']] = dict(seat_id=seat['seat_id'], unit_price_cents=original)
                    rule_original_prices[seat['seat_id']] = original
                matched.append(rule.name)
                below_cost_permissions.append(False)
                results.append(dict(policy='wanda_saved_original_price_v1', original_total_fen=original * count,
                    total_price_fen=original * count, unit_price_fen=original, seat_count=count))
                continue
            percent = 93 if original_basis == 'read' else original_probe_percent
            unit = (original * percent + 50) // 100
            for seat in group:
                lines[seat['seat_id']] = dict(seat_id=seat['seat_id'], unit_price_cents=unit)
            matched.append('已核实原价九三折' if original_basis == 'read' else '探针确认原价九折' if percent == 90 else '探针确认原价九三折')
            below_cost_permissions.append(True)
            policy = 'wanda_verified_original_readonly_93_v1' if original_basis == 'read' else f'wanda_verified_original_{percent}_v1'
            results.append(dict(policy=policy, original_total_fen=original * count,
                                total_price_fen=unit * count, unit_price_fen=unit, seat_count=count))
            continue
        rule = _match(engine, context, original, count, seat_type)
        if args.get('friday_member_offer_used') is True and not (rule and rule.allow_friday_member_offer and rule.quote_mode != qr.QUOTE_WPLUS_DIRECT):
            raise ValueError('WANDA_FRIDAY_OFFER_RULE_MISMATCH')
        if rule and rule.tiers and not original:
            raise ValueError('WANDA_PRICING_ORIGINAL_REQUIRED')
        result = engine.quote(estimate_total_fen=cost * count, seat_count=count, now=now,
                              original_total_fen=original * count if original else None,
                              brand='万达影城', cinema=context['cinema'], hall_name=context['hall_name'],
                              movie_name=context.get('movie_name', ''),
                              seat_type=seat_type, channel='WANDA')
        if result.total_price_fen <= 0 or any('分档报价未生效' in n or '规则冲突' in n for n in result.notes):
            raise ValueError('WANDA_PRICING_RULE_CONFLICT')
        results.append(asdict(result))
        below_cost_permissions.append(bool(rule and rule.allow_rounding_below_cost))
        if rule and rule.name not in matched:
            matched.append(rule.name)
        for seat in group:
            lines[seat['seat_id']] = dict(seat_id=seat['seat_id'], unit_price_cents=result.unit_price_fen)
    if frozen and frozen_rule_prices != rule_original_prices:
        raise ValueError('WANDA_ORIGINAL_READ_POLICY_CHANGED')
    # Freeze the rule and matching time, so later edits cannot rewrite an offer.
    context = {**context, 'rules': [asdict(r) for r in rules if not matched or r.name in matched]}
    if original_probe_ids:
        context['original_probe_seats'] = original_probe_ids
        context['original_probe_percent'] = original_probe_percent
    if original_reads:
        context['original_read_prices'] = original_reads
        context['original_read_percent'] = 93
        if rule_original_prices:
            context['original_read_rule_prices'] = rule_original_prices
    return dict(allow_rounding_below_cost=all(below_cost_permissions),
                supplier_cost_verified=not bool(original_reads),
                cost_basis='verified_official_reference' if original_reads else 'verified_member_price',
                channel_cost_floor_fen=sum(s['raw_unit_price_cents'] for s in seats), seats=[lines[s['seat_id']] for s in seats], context=context,
                pricing_rule_id=' / '.join(matched) or '（无命中规则，按成本报）',
                pricing_rule_revision=context['revision'], results=results)
