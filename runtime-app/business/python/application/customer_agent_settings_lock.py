"""One reentrant cross-process guard for legacy and Runtime shop configuration writers."""
from contextlib import contextmanager, closing
from contextvars import ContextVar
import os
import sqlite3
from threading import RLock
from .data_paths import DATA

_HELD = ContextVar('customer_agent_config_write_guard', default=False)
_THREAD = RLock()

@contextmanager
def configuration_guard():
    with _THREAD:
        if _HELD.get():
            yield
            return
        DATA.mkdir(parents=True, exist_ok=True)
        filename = DATA / 'shop-config-write-lock.sqlite3'
        with closing(sqlite3.connect(filename, timeout=10)) as db:
            os.chmod(filename, 0o600)
            db.execute('BEGIN IMMEDIATE')
            token = _HELD.set(True)
            try:
                yield
                db.commit()
            except BaseException:
                db.rollback()
                raise
            finally:
                _HELD.reset(token)
