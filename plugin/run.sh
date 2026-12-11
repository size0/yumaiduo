#!/bin/bash
set -a
. /etc/ticket-system-v5/plugin.env
set +a
export BASE_URL=https://wd.xdw0.cn
export PORT=4100
export HOST=127.0.0.1
export V5_BACKEND_URL=http://127.0.0.1:8801
export V5_BACKEND_SECRET_FILE=/var/lib/ticket-agent/backend-secret.json
export PLUGIN_EXECUTION_JOURNAL_DIR=/var/lib/ticket-agent/journal
export YUMAIDUO_AUTO_REGISTER=true
exec /usr/bin/node /home/ubuntu/ticket-agent-plugin/src/server.mjs