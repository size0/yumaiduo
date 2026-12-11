"""One data root, selected before importing any application runtime.

Unset preserves the existing installation. An explicit override must be
absolute; this module neither creates directories nor reads configuration.
"""
import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
configured = os.getenv('TICKET_DATA_DIR', '')
if configured:
    if not Path(configured).is_absolute():
        raise ValueError('TICKET_DATA_DIR_MUST_BE_ABSOLUTE')
    DATA = Path(configured).resolve()
else:
    DATA = PROJECT_ROOT / 'data'
