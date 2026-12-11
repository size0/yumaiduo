"""Isolated stdio adapter to the business package owned by this Runtime."""
import base64
import contextlib
import dataclasses
import io
import json
import os
import re
import sys
from pathlib import Path
import sqlite3


def effective_knowledge(saved):
    # Original UI has one experience textarea. Preserve historic channel notes
    # on disk, but an explicitly saved common field is the authoritative text.
    return {'common': saved['common']} if 'common' in saved else saved


def dispatch(body):
    native_root = Path(__file__).resolve().parents[1] / 'business' / 'python'
    data_root = Path(os.environ.get('CUSTOMER_BUSINESS_DATA_DIR', ''))
    if not os.environ.get('CUSTOMER_BUSINESS_DATA_DIR') or not data_root.is_absolute():
        raise ValueError('CUSTOMER_BUSINESS_DATA_DIR_REQUIRED')
    os.environ['TICKET_DATA_DIR'] = str(data_root)
    sys.path.insert(0, str(native_root))
    # Reuse the same rotating plugin handoff file in the original read client.
    if os.environ.get("YUMAIDUO_SECRET_FILE"):
        os.environ.setdefault("V5_BACKEND_SECRET_FILE", os.environ["YUMAIDUO_SECRET_FILE"])
    from application import shop_scope
    identity = body["identity"]
    channel = False
    if os.environ.get('AGENT_CHANNEL_ROUTES', '[]') != '[]':
        from application.agent_channel_identity import channel_identity_allowed
        channel = channel_identity_allowed(identity)
    from application.xianyu_reception import supported_identity
    if not supported_identity(identity) and not channel:
        raise ValueError("TRIAL_SCOPE_REJECTED")
    with shop_scope.scope(identity['tenant_id'], identity['shop_id'], platform=identity['platform']):
        action = body["action"]
        args = body.get("args") or {}
        if action == 'lp_force_render':
            from application.customer_agent_fulfillment import perform
            return perform(identity, 'force_render', args['job_id'], resolution_id=args['resolution_id'])
        if action in ('lp_intercept', 'lp_intercept_poll'):
            from application.customer_agent_intercept import perform
            return perform(identity, 'cancel' if action == 'lp_intercept' else 'poll', args['intercept_id'])
        if action == 'ticket_guide_image':
            from application.customer_agent_ticket_guide import read_image
            return read_image(identity, args)
        if action == 'lp_existing_read':
            from application.customer_agent_fulfillment import read_existing
            return read_existing(args['supplier_order_id'])
        if action in ('lp_create', 'lp_poll', 'lp_render', 'lp_refresh'):
            from application.customer_agent_fulfillment import perform
            return perform(identity, action[3:], args['job_id'])
        if action in ("settings_read", "settings_save"):
            from application.customer_agent_settings import read_config, save_config
            from application.customer_agent_settings_lock import configuration_guard
            with configuration_guard():
                return read_config(identity) if action == "settings_read" else save_config(identity, args)
        if action == 'model_preview':
            import settings
            from application.model_config import preview_connection
            return preview_connection(settings.load().assistant.model_name, args)
        if action in ("pricing_read", "pricing_save", "pricing_preview"):
            from application.customer_agent_pricing import read_config, save_config, preview
            return read_config(identity) if action == "pricing_read" else save_config(identity,args) if action == "pricing_save" else preview(identity,args)
        if action == 'wanda_price':
            from application.customer_agent_wanda_pricing import price_verified
            return price_verified(identity, args)
        if action == 'wanda_pricing_context':
            from application.customer_agent_wanda_pricing import friday_context
            return friday_context(identity, args)
        if action == "sync_ledger":
            from application.customer_agent_ledger import publish
            return publish(identity, args["snapshot"])
        if action == "ledger_view":
            from application.customer_agent_ledger import records_for
            return records_for(identity)
        if action == "ledger_shop_view":
            from application.customer_agent_ledger import records_for_shop
            return records_for_shop(identity, args)
        if action == "operating_shop_cost":
            from application.customer_agent_ledger import set_shop_cost
            return set_shop_cost(identity, args)
        if action == "operating_cost":
            from application.customer_agent_ledger import set_cost
            return set_cost(identity, args)
        if action == "manual_bind_quote":
            from application.customer_agent_ledger import bind_manual_quote
            return bind_manual_quote(identity, args)
        if action == "issuance_deduction":
            from application.customer_agent_ledger import set_deduction
            return set_deduction(identity, args)
        if action == "config":
            from application.customer_agent_settings_lock import configuration_guard
            with configuration_guard():
                import settings
                from application.model_config import connection_snapshot
                cfg = settings.load()
                raw = shop_scope.read()
                from application.store import load_credentials
                credentials = load_credentials() or {}
                model = connection_snapshot(cfg.assistant.model_name, credentials=credentials, raw=raw)
                from application.customer_agent_settings import read_config
                snapshot = read_config(identity, cfg=cfg, raw=raw, model_connection=model, credentials=credentials)
                from application.customer_channel_settings import runtime_policy
                return {**runtime_policy(identity, cfg, snapshot=snapshot), "model": model.model, "api_key": model.api_key,
                        "endpoint": model.base_url.rstrip("/") + "/chat/completions",
                        "quote_ttl_minutes": cfg.recognize_quote.quote_ttl_minutes,
                        "notices": (raw.get("agent_runtime") or {}).get("unified_notices") or {},
                        "permissions": (raw.get("agent_runtime") or {}).get("unified_permissions") or {},
                        "knowledge": effective_knowledge((raw.get("agent_runtime") or {}).get("unified_knowledge") or {}),
                        "agent": (raw.get("agent_runtime") or {}).get("unified_agent") or {},
                        "memory": (raw.get("agent_runtime") or {}).get("unified_memory") or {},
                        "reply_stage": (raw.get("agent_runtime") or {}).get("unified_reply_stage") or {}}
        if action == "rasterize":
            from application.node_seat_png import render
            png, width, height = render(args["svg"])
            return {"png": base64.b64encode(png).decode("ascii"), "width": width, "height": height}
        if action == "related_orders":
            # Historical facts remain readable without constructing a legacy
            # service, initializing its stores or starting background workers.
            from application.data_paths import DATA
            path = DATA / 'orders.sqlite3'
            keys = ('tenant_id', 'shop_id', 'buyer_id', 'chat_id')
            if any(not identity.get(key) for key in keys):
                raise ValueError('ORDER_IDENTITY_REQUIRED')
            if not path.is_file():
                return []
            with contextlib.closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)) as db:
                rows = db.execute('SELECT payload FROM orders').fetchall()
            found = set()
            for raw, in rows:
                try:
                    row = json.loads(raw)
                    if (row.get('platform', 'xianyu') == identity['platform']
                            and all(row.get(k) == identity[k] for k in keys)
                            and row.get('platform_order_id')):
                        found.add(str(row['platform_order_id']))
                except (ValueError, TypeError, AttributeError):
                    continue
            return sorted(found)
        if action not in {"quote", "recognize", "recognize_async", "cities", "cinemas", "movies",
                          "movie_detail", "shows", "seats"}:
            raise ValueError("BUSINESS_ACTION_NOT_ALLOWED")
        # Reuse the read-only SDK directly. Constructing TicketService here loads
        # old dialogue, session/order stores and background machinery on every call.
        from application.store import load_credentials
        from application.channel_policy import QUOTE_ONLY, execution_scope
        from application.channel_supplier_transport import PolicyTransport
        from integrations.liangpiao.client import LiangPiaoClient, UrllibTransport
        from integrations.liangpiao.api import LiangPiaoAPI
        credentials = load_credentials() or {}
        if not credentials.get("app_key") or not credentials.get("app_secret"):
            raise ValueError("LIANGPIAO_CREDENTIAL_REQUIRED")
        client = LiangPiaoClient(credentials["app_key"], credentials["app_secret"],
            base_url=credentials.get("base_url") or "https://portal-web-v3.liangpiao.net.cn",
            transport=PolicyTransport(UrllibTransport()))
        with execution_scope(QUOTE_ONLY):
            api = LiangPiaoAPI(client)
            if action == "quote":
                from application.customer_agent_liangpiao import quote_verified
                return quote_verified(api, identity, args["recognition"], args["selected_names"])
            if action == "recognize_async":
                # 异步识别：先提交任务再轮询；完成即返回，超时或失败回落到同步识别。
                import hashlib as _hashlib
                import time as _time
                _url = args["image_url"]
                _city = args.get("city_name") or None
                try:
                    _key = _hashlib.sha256((_url + "|" + (_city or "")).encode()).hexdigest()[:32]
                    _task = api.ch7_recognize_async(_url, out_trade_no="agent-" + _key, city_name=_city)
                    _task_id = _task.get("taskId")
                    _deadline = _time.monotonic() + 8.5
                    while _task_id and _time.monotonic() < _deadline:
                        _detail = api.ch7_task_detail(str(_task_id))
                        _status = str(_detail.get("status") or "").upper()
                        if _status == "SUCCESS":
                            from integrations.liangpiao.api import RecognitionResult as _RecognitionResult
                            return dataclasses.asdict(_RecognitionResult.from_data(_detail.get("result") or {}))
                        if _status in ("FAIL", "FAILED", "ERROR"):
                            break
                        _time.sleep(0.25)
                except Exception:
                    pass
                return dataclasses.asdict(api.ch7_recognize(args["image_url"], args.get("city_name") or None))
            if action == "recognize":
                return dataclasses.asdict(api.ch7_recognize(args["image_url"], args.get("city_name") or None))
            if action == "cities":
                return api.ch4_city_list(args.get("keyword"))
            if action == "cinemas":
                return api.ch4_cinema_list(city_code=args.get("city_code") or None,
                    keyword=args.get("keyword"), page=args.get("page", 1), page_size=200)
            if action == "movies":
                return api.ch4_movie_list(city_code=args.get("city_code") or None,
                    keyword=args.get("keyword"), page=args.get("page", 1), page_size=200)
            if action == "movie_detail":
                return api.ch4_movie_detail(args["movie_id"])
            if action == "shows":
                return api.ch4_show_list(args["cinema_id"], args["date"], args.get("movie_id"))
            return dataclasses.asdict(api.ch4_seat_list(args["show_id"]))



if __name__ == "__main__":
    try:
        body = json.loads(sys.stdin.read(8 * 1024 * 1024))
        with contextlib.redirect_stdout(io.StringIO()):
            value = dispatch(body)
        print(json.dumps({"ok": True, "data": value}, ensure_ascii=False, default=str))
    except Exception as exc:
        # Upstream exception bodies may contain credential-bearing requests.
        message = str(exc)
        if isinstance(locals().get('body'), dict) and body.get('action') == 'rasterize':
            code = 'SEAT_PNG_RENDER_FAILED'
        else:
            # 业务层大量用 ValueError("BIND_QUOTE_NOT_FOUND") 这类大写错误码表达原因，
            # 直接丢成 "ValueError" 会让控制台只看到「调试服务暂不可用」，无法排查。
            code = message if re.fullmatch(r"[A-Z][A-Z0-9_]{1,100}", message) else type(exc).__name__
        print(json.dumps({"ok": False, "error": code}))
        sys.exit(1)
