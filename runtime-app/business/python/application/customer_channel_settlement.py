"""Pure integer verification of an explicitly frozen PDD checkout settlement."""
import json
import sqlite3


def verify_settlement(plan: dict, identity: dict) -> dict:
    """Reject plans whose frozen checkout arithmetic or rollout scope changed."""
    if (not isinstance(plan, dict) or identity.get('platform') != 'pinduoduo'
            or identity.get('tenant_id') != '107' or identity.get('shop_id') != '383244981'):
        raise ValueError('PDD_SETTLEMENT_INVALID')
    keys = {'version', 'base_target_total_fen', 'buyer_total_fen', 'card_total_fen',
            'discount_total_fen', 'quantity_unit_fen', 'purchase_quantity',
            'discount_bps', 'rounding', 'adjustment_fen', 'cost_floor_fen'}
    if (set(plan) != keys or plan['version'] not in ('pdd-discount-nearest-v1', 'pdd-discount-nearest-floor-v2')
            or plan['discount_bps'] != 9900 or plan['rounding'] != 'nearest'
            or any(type(plan[k]) is not int for k in keys - {'version', 'rounding'})):
        raise ValueError('PDD_SETTLEMENT_INVALID')
    base, unit, floor = (plan[k] for k in ('base_target_total_fen', 'quantity_unit_fen', 'cost_floor_fen'))
    if not 0 < base <= 1_000_000_000 or not 0 < unit <= 100_000_000 or floor < 0 or unit * 9900 % 10000:
        raise ValueError('PDD_SETTLEMENT_INVALID')
    quantity = (base * 10000 * 2 + unit * 9900) // (unit * 9900 * 2)
    if plan['version'] == 'pdd-discount-nearest-floor-v2':
        # Only the original nearest unit's shortfall permits exactly one extra.
        # V1 arithmetic remains unchanged for already frozen historical cards.
        if floor > base or not 1 <= quantity <= 999999 or quantity * unit * 9900 // 10000 >= floor:
            raise ValueError('PDD_SETTLEMENT_INVALID')
        quantity += 1
    gross, net = quantity * unit, quantity * unit * 9900 // 10000
    if (not 1 <= quantity <= 999999 or not 0 < net <= gross <= 1_000_000_000 or net < floor
            or plan['purchase_quantity'] != quantity or plan['card_total_fen'] != gross
            or plan['buyer_total_fen'] != net or plan['discount_total_fen'] != gross - net
            or plan['adjustment_fen'] != net - base):
        raise ValueError('PDD_SETTLEMENT_INVALID')
    return plan


def verify_derived_contract(
    db: sqlite3.Connection, row: sqlite3.Row, contract: dict, option: dict,
) -> None:
    """Keep every supplier term except the explicitly derived sell total intact."""
    plan = option.get('channel_settlement')
    if not plan:
        if contract.get('channel_settlement') or contract.get('channel_pricing_base_reference'):
            raise ValueError('PDD_SETTLEMENT_CONTRACT_MISMATCH')
        return
    verify_settlement(plan, contract['identity'])
    saved = db.execute('SELECT kind,body FROM references_store WHERE id=? AND scope=?',
                       (contract.get('channel_pricing_base_reference'), row['scope'])).fetchone()
    if not saved or saved['kind'] != 'liangpiao_supplier_contract':
        raise ValueError('PDD_SETTLEMENT_BASE_CONTRACT_REQUIRED')
    original = json.loads(saved['body'])
    floor = 0 if original.get('allow_rounding_below_cost') is True else original.get('pricing_cost_cents')
    expected = {**original, 'total_sell_cents': plan['buyer_total_fen'],
                'channel_settlement': plan, 'channel_pricing_base_reference': contract['channel_pricing_base_reference']}
    if (original.get('total_sell_cents') != plan['base_target_total_fen']
            or floor != plan['cost_floor_fen'] or contract != expected):
        raise ValueError('PDD_SETTLEMENT_CONTRACT_MISMATCH')
