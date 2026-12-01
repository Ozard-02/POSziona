#!/bin/sh
# POSziona on Alpine — per-machine setup for a till (kiosk and/or server).
#
# Run it as root from the POSziona checkout on the machine:
#
#   sh scripts/alpine/setup-posziona.sh --role kiosk \
#       --wifi-ssid POSZIONA --wifi-psk 'change-me-123' --station cassa-2
#
# Roles:
#   server        headless POSziona server (data + own printer bridge + hotspot)
#   kiosk         fullscreen client window (own printer bridge, joins hotspot)
#   server+kiosk  both on one machine (small parties)
#
# Idempotent: safe to re-run after changing flags. Full manual recipe and
# live checklist: docs/alpine-kiosk.md. Needs internet once (apk + pip).
set -eu

ALPINE_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR=$(CDPATH= cd -- "$ALPINE_DIR/../.." && pwd)

ROLE=
SERVER_URL=
STATION=
PRINTER_DEVICE=
PRINTER_BAUD=9600
WIFI_SSID=
WIFI_PSK=
WIFI_IFACE=wlan0
DATA_DIR=/srv/posziona
GUI=gtk
HOTSPOT=1
NO_WIFI=0
DRY_RUN=0
NO_LBU=0
PRINT_PKGS=0
TEST_PRINT=0

WORK_DIR="${TMPDIR:-/tmp}/posziona-setup.$$"
mkdir -p "$WORK_DIR"
trap 'rm -rf "$WORK_DIR"' EXIT

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
run() {
    if [ "$DRY_RUN" = 1 ]; then
        printf '  [dry-run] %s\n' "$*"
    else
        "$@"
    fi
}
need_val() { [ "$#" -ge 2 ] || die "missing value for $1"; }

usage() {
    cat <<'EOF'
POSziona Alpine setup

Usage: sh scripts/alpine/setup-posziona.sh --role ROLE [options]

  --role server|kiosk|server+kiosk   required
  --station NAME                     this till's id (default: hostname)
  --server-url URL                   POS server URL (kiosk default:
                                     http://10.42.0.1:5000/; server+kiosk
                                     default: http://127.0.0.1:5000/)
  --wifi-ssid SSID                   hotspot name (server) / network to
                                     join (kiosk)
  --wifi-psk PSK                     WPA2 password (8+ chars)
  --wifi-iface IFACE                 Wi-Fi interface (default: wlan0)
  --no-hotspot                       server: do not create the hotspot
  --no-wifi                          kiosk: Ethernet only, do not join
  --printer-device PATH              thermal printer (default: auto-detect
                                     /dev/usb/lp*, /dev/ttyUSB*, /dev/ttyACM*)
  --printer-baud N                   serial baud (default: 9600)
  --data-dir PATH                    server data (default: /srv/posziona)
  --gui gtk|qt                       window stack (default: gtk = WebKitGTK,
                                     no Chromium; qt = PySide6/Qt WebEngine)
  --no-lbu                           do not `lbu commit` (diskless mode)
  --test-print                       send a test ticket to the local printer
  --dry-run                          print actions, change nothing
  --print-packages                   print the resolved package list, exit
  -h, --help                         this help
EOF
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --role) need_val "$@"; ROLE=$2; shift 2 ;;
        --server-url) need_val "$@"; SERVER_URL=$2; shift 2 ;;
        --station) need_val "$@"; STATION=$2; shift 2 ;;
        --wifi-ssid) need_val "$@"; WIFI_SSID=$2; shift 2 ;;
        --wifi-psk) need_val "$@"; WIFI_PSK=$2; shift 2 ;;
        --wifi-iface) need_val "$@"; WIFI_IFACE=$2; shift 2 ;;
        --printer-device) need_val "$@"; PRINTER_DEVICE=$2; shift 2 ;;
        --printer-baud) need_val "$@"; PRINTER_BAUD=$2; shift 2 ;;
        --data-dir) need_val "$@"; DATA_DIR=$2; shift 2 ;;
        --gui) need_val "$@"; GUI=$2; shift 2 ;;
        --no-hotspot) HOTSPOT=0; shift ;;
        --no-wifi) NO_WIFI=1; shift ;;
        --no-lbu) NO_LBU=1; shift ;;
        --test-print) TEST_PRINT=1; shift ;;
        --dry-run) DRY_RUN=1; shift ;;
        --print-packages) PRINT_PKGS=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option: $1 (see --help)" ;;
    esac
done

[ "$(id -u)" = 0 ] || die "run this script as root"
[ -f /etc/alpine-release ] || die "this setup script is for Alpine Linux"
[ -f "$APP_DIR/scripts/run_pos.py" ] || \
    die "POSziona checkout not found at $APP_DIR (scripts/run_pos.py missing)"
[ -n "$ROLE" ] || die "--role server|kiosk|server+kiosk is required"
case "$ROLE" in
    server|kiosk|server+kiosk) ;;
    *) die "invalid --role: $ROLE" ;;
esac
case "$GUI" in gtk|qt) ;; *) die "--gui must be gtk or qt" ;; esac
case "$PRINTER_BAUD" in ''|*[!0-9]*) die "--printer-baud must be a number" ;; esac

[ -n "$STATION" ] || STATION=$(hostname | cut -d. -f1 | tr 'A-Z' 'a-z' \
    | sed 's/[^a-z0-9_-]/-/g' | cut -c1-32)
printf '%s' "$STATION" | grep -Eq '^[a-z0-9][a-z0-9_-]{0,31}$' || \
    die "invalid station id: $STATION (a-z, 0-9, dash, underscore; 1-32)"

case "$ROLE" in
    kiosk) [ -n "$SERVER_URL" ] || SERVER_URL=http://10.42.0.1:5000/ ;;
    server+kiosk) [ -n "$SERVER_URL" ] || SERVER_URL=http://127.0.0.1:5000/ ;;
esac
case "$SERVER_URL" in
    '') ;;
    */) ;;
    *) SERVER_URL="$SERVER_URL/" ;;
esac

if [ "$ROLE" = kiosk ]; then
    if [ "$NO_WIFI" = 0 ]; then
        [ -n "$WIFI_SSID" ] || die "kiosk needs --wifi-ssid/--wifi-psk (or --no-wifi)"
    fi
elif [ "$HOTSPOT" = 1 ]; then
    [ -n "$WIFI_SSID" ] || die "server needs --wifi-ssid/--wifi-psk (or --no-hotspot)"
fi
if [ -n "$WIFI_SSID" ] && [ "${#WIFI_PSK}" -lt 8 ]; then
    die "--wifi-psk must be at least 8 characters (WPA2)"
fi

# ---------------------------------------------------------------
# Packages (--print-packages lets the test suite resolve them)
# ---------------------------------------------------------------
PKGS="python3 py3-pip socat acpid acpid-openrc alpine-conf usbutils"
if [ "$GUI" = qt ]; then
    GUI_PKGS="py3-pyside6 py3-qtpy qt6-qtwebengine font-dejavu"
else
    GUI_PKGS="py3-gobject3 gtk+3.0 webkit2gtk-4.1 font-dejavu dbus"
fi
X_PKGS="xorg-server xinit xset xf86-input-libinput openbox \
    xf86-video-amdgpu xf86-video-intel xf86-video-nouveau \
    xf86-video-vesa xf86-video-fbdev mesa-dri-gallium \
    eudev udev-init-scripts udev-init-scripts-openrc"
HOTSPOT_PKGS="hostapd hostapd-openrc dnsmasq dnsmasq-openrc"
WPA_PKGS="wpa_supplicant wpa_supplicant-openrc"

case "$ROLE" in
    server)
        if [ "$HOTSPOT" = 1 ]; then PKGS="$PKGS $HOTSPOT_PKGS"; fi
        ;;
    kiosk)
        PKGS="$PKGS $GUI_PKGS $X_PKGS"
        if [ "$NO_WIFI" = 0 ]; then PKGS="$PKGS $WPA_PKGS"; fi
        ;;
    server+kiosk)
        PKGS="$PKGS $GUI_PKGS $X_PKGS"
        if [ "$HOTSPOT" = 1 ]; then PKGS="$PKGS $HOTSPOT_PKGS"; fi
        ;;
esac

if [ "$PRINT_PKGS" = 1 ]; then
    printf '%s\n' "$PKGS"
    exit 0
fi

# ---------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------
sed_escape() { printf '%s' "$1" | sed 's/[\\&|]/\\&/g'; }

render() { # render <template> <dest> [mode]
    src=$1
    dest=$2
    mode=${3:-644}
    tmp="$WORK_DIR/$(basename "$dest")"
    sed \
        -e "s|@APP_DIR@|$APP_DIR|g" \
        -e "s|@DATA_DIR@|$DATA_DIR|g" \
        -e "s|@SERVER_URL@|$SERVER_URL|g" \
        -e "s|@STATION@|$STATION|g" \
        -e "s|@WIFI_IFACE@|$WIFI_IFACE|g" \
        -e "s|@WIFI_SSID@|$(sed_escape "$WIFI_SSID")|g" \
        -e "s|@WIFI_PSK@|$(sed_escape "$WIFI_PSK")|g" \
        "$src" > "$tmp"
    run mkdir -p "$(dirname "$dest")"
    run install -m "$mode" "$tmp" "$dest"
}

write_file() { # write_file <path> — content on stdin
    dest=$1
    if [ "$DRY_RUN" = 1 ]; then
        printf '  [dry-run] write %s\n' "$dest"
        cat >/dev/null
    else
        mkdir -p "$(dirname "$dest")"
        cat > "$dest"
    fi
}

replace_block() { # replace_block <file> <name> <content-file>
    file=$1
    name=$2
    content=$3
    if [ "$DRY_RUN" = 1 ]; then
        printf '  [dry-run] update %s block in %s\n' "$name" "$file"
        return 0
    fi
    [ -f "$file" ] || : > "$file"
    sed -i "/^# POSZIONA-$name-BEGIN$/,/^# POSZIONA-$name-END$/d" "$file"
    {
        echo "# POSZIONA-$name-BEGIN"
        cat "$content"
        echo "# POSZIONA-$name-END"
    } >> "$file"
}

interface_configured() { # interface_configured <iface>
    iface=$1
    [ -f /etc/network/interfaces ] || return 1
    sed '/^# POSZIONA-WIFI-BEGIN$/,/^# POSZIONA-WIFI-END$/d' \
        /etc/network/interfaces \
        | grep -Eq "^(auto|iface) $iface( |$)"
}

render_interfaces_block() { # render_interfaces_block hotspot|kiosk
    kind=$1
    src="$ALPINE_DIR/interfaces-$kind"
    tmp="$WORK_DIR/interfaces-$kind"
    sed -e "s|@WIFI_IFACE@|$WIFI_IFACE|g" "$src" > "$tmp"
    replace_block /etc/network/interfaces WIFI "$tmp"
}

check_persistent_data_dir() {
    if [ "$DRY_RUN" = 1 ]; then return 0; fi
    fstype=$(awk -v dir="$DATA_DIR" '
        $2 == "/" { best = "/"; besttype = $3 }
        index(dir, $2) == 1 && length($2) > length(best) {
            best = $2; besttype = $3
        }
        END { print besttype }' /proc/mounts)
    case "$fstype" in
        tmpfs|ramfs)
            die "$DATA_DIR is on $fstype (RAM): sales would be lost on reboot. Mount a persistent partition there and re-run." ;;
    esac
}

# ---------------------------------------------------------------
# Packages, users, directories
# ---------------------------------------------------------------
say "POSziona setup — role=$ROLE station=$STATION"
if [ "$DRY_RUN" = 1 ]; then say "DRY RUN: nothing will be changed"; fi

say "Enabling the community repository"
if ! grep -Eq '^[^#].*/community' /etc/apk/repositories; then
    run setup-apkrepos -c -1
fi
run apk update

say "Installing packages"
run apk add --no-cache $PKGS

if [ "$ROLE" != server ]; then
    # X input (libinput) needs udev; the official helper also disables mdev.
    # In containers the daemons cannot start, but the runlevel wiring is
    # still applied and a real boot starts them.
    say "Device manager (udev)"
    if ! run setup-devd udev; then
        printf 'WARNING: setup-devd could not start udev now; it will start at boot.\n' >&2
    fi
fi

if ! id posziona >/dev/null 2>&1; then
    run adduser -D -H -s /sbin/nologin posziona
fi
if [ "$ROLE" != server ]; then
    if ! id kiosk >/dev/null 2>&1; then
        run adduser -D -h /home/kiosk -s /bin/sh kiosk
    fi
    run addgroup kiosk video || true
    run addgroup kiosk input || true
fi

if [ "$ROLE" != kiosk ]; then
    say "Preparing the data directory"
    run mkdir -p "$DATA_DIR"
    run chown -R posziona:posziona "$DATA_DIR"
    check_persistent_data_dir
fi

# ---------------------------------------------------------------
# Python environment
# ---------------------------------------------------------------
say "Python environment"
if [ "$ROLE" = server ]; then
    run python3 -m venv "$APP_DIR/venv"
    run "$APP_DIR/venv/bin/pip" install --quiet --upgrade pip
    run "$APP_DIR/venv/bin/pip" install --quiet flask flask-cors pyserial
else
    # --system-site-packages: pywebview must see the system GTK/WebKit
    # (or PySide6) bindings; pip only installs the pure-Python pieces.
    run python3 -m venv --system-site-packages "$APP_DIR/venv"
    run "$APP_DIR/venv/bin/pip" install --quiet --upgrade pip
    run "$APP_DIR/venv/bin/pip" install --quiet flask flask-cors pywebview
fi

# ---------------------------------------------------------------
# Printer bridge (every till prints on its own printer)
# ---------------------------------------------------------------
say "Printer bridge"
render "$ALPINE_DIR/posziona-printer-bridge" \
    /usr/local/bin/posziona-printer-bridge 755
render "$ALPINE_DIR/posziona-printer-test" \
    /usr/local/bin/posziona-printer-test 755
run install -m 755 "$ALPINE_DIR/posziona-printer.init" \
    /etc/init.d/posziona-printer
write_file /etc/conf.d/posziona-printer <<EOF
# Managed by setup-posziona.sh
PRINTER_DEVICE="$PRINTER_DEVICE"
PRINTER_BAUD=$PRINTER_BAUD
PRINTER_PORT=9100
EOF
run rc-update add posziona-printer default
if [ "$TEST_PRINT" = 1 ]; then
    say "Test ticket (check the printer)"
    if ! run /usr/local/bin/posziona-printer-test; then
        printf 'WARNING: test ticket failed; check the device and baud.\n' >&2
    fi
fi
run rc-update add acpid default
write_file /etc/acpi/events/posziona-power <<'EOF'
# Power button: clean shutdown (OpenRC stops Posziona -> DB checkpoint).
event=button/power
action=/sbin/poweroff
EOF

# ---------------------------------------------------------------
# Server role
# ---------------------------------------------------------------
if [ "$ROLE" != kiosk ]; then
    say "POSziona server service"
    render "$ALPINE_DIR/posziona-server.sh" /usr/local/bin/posziona-server 755
    run install -m 755 "$ALPINE_DIR/posziona.init" /etc/init.d/posziona
    run rc-update add posziona default
fi

# ---------------------------------------------------------------
# Kiosk role
# ---------------------------------------------------------------
if [ "$ROLE" != server ]; then
    say "Kiosk window"
    render "$ALPINE_DIR/kiosk.profile" /home/kiosk/.profile 644
    render "$ALPINE_DIR/kiosk.xinitrc" /home/kiosk/.xinitrc 755
    run chown kiosk:kiosk /home/kiosk/.profile /home/kiosk/.xinitrc
    if [ "$DRY_RUN" = 1 ]; then
        printf '  [dry-run] set tty1 autologin for kiosk in /etc/inittab\n'
    elif grep -q '^tty1::respawn:/bin/login -f kiosk' /etc/inittab; then
        :
    elif grep -q '^tty1::' /etc/inittab; then
        sed -i 's|^tty1::.*|tty1::respawn:/bin/login -f kiosk|' /etc/inittab
    else
        printf 'tty1::respawn:/bin/login -f kiosk\n' >> /etc/inittab
    fi

    if [ "$ROLE" = kiosk ] && [ "$NO_WIFI" = 0 ]; then
        say "Wi-Fi (join the POS hotspot)"
        if [ -e "/sys/class/net/$WIFI_IFACE" ]; then
            :
        elif [ "$DRY_RUN" = 0 ]; then
            die "Wi-Fi interface $WIFI_IFACE not found (use --wifi-iface)"
        fi
        tmp="$WORK_DIR/wpa.conf"
        sed \
            -e "s|@WIFI_SSID@|$(sed_escape "$WIFI_SSID")|g" \
            -e "s|@WIFI_PSK@|$(sed_escape "$WIFI_PSK")|g" \
            "$ALPINE_DIR/wpa_supplicant.conf" > "$tmp"
        if [ "$DRY_RUN" = 1 ]; then
            printf '  [dry-run] update WIFI block in /etc/wpa_supplicant/wpa_supplicant.conf\n'
        else
            conf=/etc/wpa_supplicant/wpa_supplicant.conf
            mkdir -p /etc/wpa_supplicant
            [ -f "$conf" ] || : > "$conf"
            grep -q '^ctrl_interface=' "$conf" || \
                printf 'ctrl_interface=/var/run/wpa_supplicant\n' >> "$conf"
            replace_block "$conf" WIFI "$tmp"
        fi
        if ! interface_configured "$WIFI_IFACE"; then
            render_interfaces_block kiosk
        fi
        run rc-update add wpa_supplicant default
    fi
fi

# ---------------------------------------------------------------
# Hotspot (server role)
# ---------------------------------------------------------------
if { [ "$ROLE" = server ] || [ "$ROLE" = server+kiosk ]; } && [ "$HOTSPOT" = 1 ]; then
    say "Wi-Fi hotspot (10.42.0.1)"
    if [ "$DRY_RUN" = 0 ] && [ ! -e "/sys/class/net/$WIFI_IFACE" ]; then
        die "Wi-Fi interface $WIFI_IFACE not found (use --wifi-iface)"
    fi
    if interface_configured "$WIFI_IFACE"; then
        die "$WIFI_IFACE is already configured in /etc/network/interfaces.
The hotspot needs that card. Install over Ethernet, free the interface,
or pass --wifi-iface <other>."
    fi
    render "$ALPINE_DIR/hostapd.conf" /etc/hostapd/hostapd.conf 600
    render "$ALPINE_DIR/dnsmasq.conf" /etc/dnsmasq.conf 644
    render_interfaces_block hotspot
    run rc-update add hostapd default
    run rc-update add dnsmasq default
fi

# ---------------------------------------------------------------
# Diskless persistence
# ---------------------------------------------------------------
if [ "$DRY_RUN" = 0 ] && [ "$NO_LBU" = 0 ] && [ -f /etc/lbu/lbu.conf ] \
        && command -v lbu >/dev/null 2>&1; then
    say "Saving the configuration (diskless mode)"
    if [ -e /etc/apk/cache ]; then
        apk cache download || true
    else
        printf 'WARNING: /etc/apk/cache is missing: installed packages may not\n' >&2
        printf '         be restored at boot. Run setup-apkcache first.\n' >&2
    fi
    lbu commit -d
fi

say "Done"
printf 'Role:    %s\n' "$ROLE"
printf 'Station: %s\n' "$STATION"
if [ -n "$SERVER_URL" ]; then printf 'Server:  %s\n' "$SERVER_URL"; fi
if [ "$ROLE" != kiosk ]; then printf 'Data:    %s\n' "$DATA_DIR"; fi
printf 'Printer: %s (baud %s) -> TCP :9100\n' \
    "${PRINTER_DEVICE:-auto-detect}" "$PRINTER_BAUD"
if [ "$HOTSPOT" = 1 ] && [ "$ROLE" != kiosk ]; then
    printf 'Hotspot: SSID %s on %s, server 10.42.0.1\n' \
        "$WIFI_SSID" "$WIFI_IFACE"
fi
cat <<'EOF'

Next:
  1. Reboot this machine (diskless systems re-materialize packages).
  2. Kiosk: the POS window opens by itself; log in with the party PIN.
  3. Server: check http://10.42.0.1:5000/ from the kiosk.
  4. Set receipt width (Admin -> Printer -> columns: 32 for 58 mm).
  5. Live checklist: docs/alpine-kiosk.md
EOF
