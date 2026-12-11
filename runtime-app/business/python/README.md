# Runtime-owned business package

These modules are checked into the new Agent project. They do not load source
from the old plugin directory. `source-manifest.json` records the imported
production source snapshot and the resulting modules.

The supplier client, request signing, pure pricing engine, shop configuration,
settings and operating ledger are retained. The old Agent/service/flow and
prompt builder are excluded. Model connection and buyer-name readers contain
only the functions used by the current Runtime.

The adapter is `runtime/backend_bridge.py`, launched with Python isolated mode.
Set `CUSTOMER_BUSINESS_DATA_DIR` to an absolute persistent directory outside all
release/source directories and optionally `CUSTOMER_BUSINESS_PYTHON`. There is
no fallback to an old code or data root. Keep credentials in that private data
directory, never in this package. Linux requires Pillow for map rasterization.

Existing installations must relocate their canonical data directory while
writers are stopped, preserving SQLite/WAL files together. A compatibility
symlink may serve the remaining old buyers; this package uses the canonical
external directory directly. Never initialize a fresh empty pricing database
as a substitute for migrating existing rules and cost/history records.

Validation: `python -m unittest discover -s tests -p test_native_business.py`,
`python scripts/check-native-pricing.py`, and the Runtime service regressions.
