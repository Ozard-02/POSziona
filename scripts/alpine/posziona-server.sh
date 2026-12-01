#!/bin/sh
# Headless Posziona server with a persistent data directory.
# Installed by scripts/alpine/setup-posziona.sh as /usr/local/bin/posziona-server.
set -eu
APP_DIR="${POSZIONA_APP_DIR:-@APP_DIR@}"
DATA_DIR="${POSZIONA_DATA_DIR:-@DATA_DIR@}"
export POSZIONA_DATA_DIR="$DATA_DIR"
export POSZIONA_LOG_DIR="$DATA_DIR/logs"
mkdir -p "$POSZIONA_LOG_DIR"
cd "$APP_DIR"
exec "$APP_DIR/venv/bin/python" scripts/run_pos.py --mode server
