"""Independent Runtime configuration using the original pure pricing engine."""
from contextlib import closing
from dataclasses import asdict
from datetime import datetime, timedelta, timezone
import json
import math
import os
import sqlite3
from . import store
from .customer_agent_ledger import _identity, _wire
from domain import quote_rules as qr


def _scope(identity):
    who = _identity(identity)
    return _wire({k:who[k] for k in ('platform','tenant_id','shop_id')})


def _db():
    path = store.DATA / 'customer-agent-pricing.sqlite3'
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=5)
    os.chmod(path,0o600)
    db.execute('CREATE TABLE IF NOT EXISTS configs(scope TEXT PRIMARY KEY,revision INTEGER NOT NULL,payload TEXT NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,at TEXT NOT NULL)')
    return db


def _rules(incoming, *, allow_no_enabled=False):
    if not isinstance(incoming,list) or len(incoming)>200: raise ValueError('规则必须为数组，最多200条')
    rules=[]
    def finite(value):
        if isinstance(value,float) and not math.isfinite(value): raise ValueError('金额和比例必须为有限数值')
        if isinstance(value,str) and len(value)>2000: raise ValueError('规则文本过长')
        if isinstance(value,list):
            if len(value)>300: raise ValueError('规则列表过长')
            for v in value: finite(v)
        if isinstance(value,dict):
            for v in value.values(): finite(v)
    finite(incoming)
    for item in incoming:
        if not isinstance(item,dict) or set(item)-set(qr.QuoteRule.__dataclass_fields__): raise ValueError('规则包含不支持的字段')
        tiers=item.get('tiers',[])
        if not isinstance(tiers,list): raise ValueError('分档必须为数组')
        parsed=[]
        for tier in tiers:
            if not isinstance(tier,dict) or set(tier)-set(qr.PricingTier.__dataclass_fields__): raise ValueError('分档包含不支持的字段')
            for key,value in tier.items():
                if key=='upper_inclusive':
                    if type(value) is not bool: raise ValueError('分档边界类型无效')
                elif type(value) is not int: raise ValueError('分档金额与比例必须为整数')
            parsed.append(qr.PricingTier(**tier))
        for key,value in item.items():
            if key in ('name','channel','seat_type','time_start','time_end','quote_mode','method','adjust','basis') and not isinstance(value,str): raise ValueError('规则名称、范围和计价方式必须为文字')
            if key in ('weight','created_seq','minimum_price_fen','rounding_fen') and type(value) is not int: raise ValueError('权重、取整和金额分必须为整数')
            if key in ('fixed_cost_fen','original_discount_bps') and value is not None and type(value) is not int: raise ValueError('成本分与折扣必须为整数')
            if key in ('enabled','capped','allow_rounding_below_cost','allow_friday_member_offer') and type(value) is not bool: raise ValueError('启停字段必须为布尔值')
            if key in ('markup_yuan','limit_yuan','price_left_yuan','price_right_yuan') and type(value) not in (int,float): raise ValueError('金额元必须为数值')
            if key in ('brands','movie_names','hall_keywords','excluded_hall_keywords','excluded_cinemas') and (not isinstance(value,list) or any(not isinstance(v,str) for v in value)): raise ValueError('适用范围必须为文字列表')
        rules.append(qr.QuoteRule(**{k:v for k,v in item.items() if k!='tiers'},tiers=parsed))
    problems=qr.validate_rules(rules)
    if allow_no_enabled and not any(r.enabled for r in rules):
        problems=[p for p in problems if p != '没有任何启用的规则 —— 报价会降级为按成本报，不赚钱']
    if problems: raise ValueError('\n'.join(str(p) for p in problems))
    return rules


def read_config(identity):
    scope=_scope(identity)
    with closing(_db()) as db, db:
        db.execute('BEGIN IMMEDIATE')
        row=db.execute('SELECT revision,payload FROM configs WHERE scope=?',(scope,)).fetchone()
        if not row:
            legacy=store.rules_payload(identity['tenant_id'],identity['shop_id'],platform=identity['platform'])
            payload={k:legacy[k] for k in ('rules','options','problems','brands','known_brands') if k in legacy}
            payload.update(source='legacy_import',imported_scope=legacy.get('scope'))
            db.execute('INSERT INTO configs VALUES(?,1,?)',(scope,_wire(payload)))
            row=(1,_wire(payload))
    payload=json.loads(row[1])
    try:
        _rules(payload['rules'])
        payload['problems']=[]
    except (ValueError,TypeError,AttributeError) as exc:
        payload['problems']=str(exc).splitlines()
    options = dict(payload.get('options') or {})
    options['quote_modes'] = list(dict.fromkeys([*options.get('quote_modes', qr.QUOTE_MODES), qr.QUOTE_WPLUS_DIRECT]))
    options['price_mode_of_quote'] = {**options.get('price_mode_of_quote', {}), qr.QUOTE_WPLUS_DIRECT:'FIXED'}
    payload['options'] = options
    return {**payload,'revision':str(row[0]),'applies_to':['WANDA','LIANGPIAO'],'ok':True}


def save_config(identity,args):
    scope=_scope(identity)
    if not isinstance(args,dict) or set(args)!={'revision','rules'} or not isinstance(args['revision'],str):
        return {'ok':False,'error':'PRICING_VALIDATION','problems':['需要规则数组和当前版本']}
    try: rules=_rules(args['rules'])
    except (ValueError,TypeError,AttributeError) as exc:
        return {'ok':False,'error':'PRICING_VALIDATION','problems':[str(exc)]}
    read_config(identity)
    with closing(_db()) as db, db:
        db.execute('BEGIN IMMEDIATE')
        revision,raw=db.execute('SELECT revision,payload FROM configs WHERE scope=?',(scope,)).fetchone()
        if str(revision)!=args['revision']: return {'ok':False,'error':'PRICING_CONFLICT','problems':['规则已更新，请重新读取后编辑']}
        payload=json.loads(raw)
        payload.update(rules=[asdict(r) for r in rules],source='runtime',problems=[])
        db.execute('UPDATE configs SET revision=?,payload=? WHERE scope=?',(revision+1,_wire(payload),scope))
        db.execute('INSERT INTO audit(scope,revision,payload,at) VALUES(?,?,?,?)',(scope,revision+1,_wire(payload),datetime.now(timezone.utc).isoformat()))
    return read_config(identity)


def engine(identity):
    cfg=read_config(identity)
    return qr.QuoteRuleEngine(_rules(cfg['rules']),rule_id='customer-agent-liangpiao',revision=cfg['revision'])


def preview(identity,args):
    _scope(identity)
    allowed={'rules','estimate_total_fen','original_total_fen','seat_count','brand','cinema','hall_name','seat_type','movie_name'}
    if not isinstance(args,dict) or set(args)-allowed: return {'ok':False,'error':'PRICING_VALIDATION','problems':['预览参数无效']}
    try:
        rules=_rules(args.get('rules'))
        for key in ('estimate_total_fen','original_total_fen'):
            if type(args.get(key)) is not int or not 0<args[key]<=1000000000: raise ValueError('预估价、原价应为大于0的整数分')
        if type(args.get('seat_count')) is not int or not 1<=args['seat_count']<=6: raise ValueError('预览张数应为1至6')
        extra={k:args[k] for k in ('brand','cinema','hall_name','seat_type','movie_name') if k in args}
        if any(not isinstance(v,str) or len(v)>300 for v in extra.values()): raise ValueError('预览范围无效')
        import settings
        from .customer_agent_liangpiao import _fallback
        result=qr.QuoteRuleEngine(rules,rule_id='draft-preview').quote(now=datetime.now(timezone(timedelta(hours=8))).time(),
            estimate_total_fen=args['estimate_total_fen'],original_total_fen=args['original_total_fen'],seat_count=args['seat_count'],channel='LIANGPIAO',**extra,**_fallback(settings.load()))
        return {'ok':True,'result':asdict(result),'preview_only':True}
    except (ValueError,TypeError,AttributeError) as exc:
        return {'ok':False,'error':'PRICING_VALIDATION','problems':[str(exc)]}
