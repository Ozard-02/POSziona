#!/bin/sh
# Posziona kiosk session: no desktop, one fullscreen till window.
# Installed by scripts/alpine/setup-posziona.sh as /home/kiosk/.xinitrc.
xset s off -dpms s noblank
openbox-session &

# Supervisor: if the till window ever exits, bring it back.
while true; do
    POSZIONA_DATA_DIR="$HOME/posziona-data" \
    POSZIONA_LOG_DIR="$HOME/logs" \
    dbus-run-session -- "@APP_DIR@/venv/bin/python" \
        "@APP_DIR@/scripts/run_pos.py" \
        --mode client --server-url "@SERVER_URL@" \
        --kiosk --station "@STATION@"
    sleep 2
done
