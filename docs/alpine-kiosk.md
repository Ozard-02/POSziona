# Alpine tills — manual install and live checklist

Two tills, one of them also the server. Each till has its own thermal
printer. The server creates a Wi-Fi hotspot; the other till joins it
automatically. No internet, no cloud, no VPN.

```
cassa-1 (server + kiosk)                    cassa-2 (kiosk)
Alpine                                       Alpine
POSziona server :5000  <-- hotspot Wi-Fi -->  Posziona window (client mode)
data + backups on disk                        no server, no data
printer bridge :9100                          printer bridge :9100
window -> 127.0.0.1:5000                      window -> 10.42.0.1:5000
```

- The kiosk runs the real Posziona window (pywebview) in client mode. No
  external browser and no Chromium package: the GTK/WebKitGTK backend is
  used by default (`--gui qt` switches to Qt WebEngine if desired).
- Printing is per till: the browser sends the receipt to the server, and
  the server forwards the ESC/POS bytes to the bridge running on the
  machine that made the sale (IP taken from the TCP connection).
- The "one server only" rule is structural: the kiosk role installs no
  server and its window runs `--mode client`.

## 1. Before you start

Per machine: 4 GB RAM or more, Wi-Fi card (AP mode needed on cassa-1),
thermal printer (USB or USB-serial), a USB stick with the Alpine
**standard** ISO (x86_64), and internet **once** during setup.

Choose the Alpine mode first:

| Mode | OS in RAM | Boot | Install effort | When |
|---|---|---|---|---|
| `sys` | no | fast | easy (setup-alpine) | default, most reliable |
| diskless, USB boot | yes | slower (packages restored from cache) | easy (installer + persist partition) | immutable till, factory reset on reboot |
| diskless, internal disk (frugal) | yes | slower | advanced (manual boot partition) | no USB stick wanted |

Measure before committing: boot time and `free -m` with the window open
on one real machine. Diskless re-materializes the extra packages from
the local APK cache at boot; with Xorg + WebKitGTK expect tens of
seconds more than sys mode.

## 2. Install Alpine (sys mode)

1. Write the ISO: `dd if=alpine-standard-3.24-x86_64.iso of=/dev/sdX bs=4M conv=fsync status=progress`
2. Boot it, log in as `root`, run `setup-alpine`.
3. Answers that matter: keyboard `it`, hostname `cassa-1` / `cassa-2`,
   network (Ethernet is easiest on cassa-1; Wi-Fi is fine for setup),
   root password, timezone `Europe/Rome`, NTP `chrony`, ssh optional,
   disk `sda` → `sys` → erase.
4. Reboot into the installed system.

The data directory (`/srv/posziona`) lives on the disk in sys mode. If
you want it on a separate partition, create and mount it at `/srv`
before running the setup script.

## 3. Install Alpine (diskless, OS in RAM)

The Alpine installer can keep the system diskless (everything runs from
RAM; configuration is stored in an apkovl on a writable partition and
extra packages are restored from a local APK cache at boot).

USB boot device variant (simplest):

1. Boot the ISO USB, log in as root.
2. Create the persist partition on the internal disk (or on the same
   USB stick): `apk add e2fsprogs cfdisk`, `cfdisk /dev/sda`, then
   `mkfs.ext4 /dev/sda2` (size 2 GB is plenty).
3. `mkdir -p /media/sda2 && mount /dev/sda2 /media/sda2`
4. Run `setup-alpine` and answer `none` to the disk question; when it
   asks where to store configs, choose `sda2`; for the APK cache use
   `/media/sda2/cache`.
5. `touch /media/sda2/cache/.boot_repository`
6. `apk cache download` (caches the packages installed so far)
7. `lbu commit -d` (writes `cassa-1.apkovl.tar.gz` on sda2)

The machine now boots from the USB stick and runs from RAM. The stick
must stay plugged in; a low-profile USB stick is fine.

Internal-disk frugal variant (advanced, no stick): keep a small boot
partition with the ISO contents and a bootloader, and the persist
partition for apkovl + APK cache. The Alpine wiki "Diskless Mode"
documents the layout; this is the same idea as a USB stick, on the
internal disk. Verify the boot before installing POSziona.

Server data must never live on tmpfs: mount the persist partition at
`/srv` (fstab, by UUID) so `POSZIONA_DATA_DIR=/srv/posziona` survives
reboots. The setup script refuses a data directory on tmpfs/ramfs.

## 4. Install POSziona (both modes)

With internet available once:

```sh
apk add git
git clone --branch v0.5.0 https://github.com/Ozard-02/POSziona /opt/posziona
cd /opt/posziona
```

cassa-1 (server + kiosk):

```sh
sh scripts/alpine/setup-posziona.sh \
    --role server+kiosk \
    --wifi-ssid POSZIONA --wifi-psk 'ScegliUnaPassword' \
    --station cassa-1
```

cassa-2 (kiosk):

```sh
sh scripts/alpine/setup-posziona.sh \
    --role kiosk \
    --wifi-ssid POSZIONA --wifi-psk 'ScegliUnaPassword' \
    --station cassa-2
```

The script is idempotent: re-run it to change flags (station, printer,
SSID). It enables the community repository, installs the role's
packages, creates the users, renders the OpenRC services and the kiosk
session, writes the hotspot/join configuration, and runs `lbu commit -d`
on diskless systems. Reboot afterwards.

Useful flags: `--printer-device /dev/ttyUSB0`, `--printer-baud 19200`,
`--test-print` (send a test ticket to the local printer right away),
`--gui qt` (Qt WebEngine instead of WebKitGTK), `--no-wifi` (Ethernet
kiosk), `--no-hotspot`, `--dry-run`, `--print-packages`.

## 5. Hotspot

- cassa-1: SSID/PSK as passed, AP address `10.42.0.1/24`, DHCP
  `10.42.0.10-50`, 2.4 GHz channel 6, no upstream/internet.
- cassa-2: joins that SSID automatically at boot (`wpa_supplicant`),
  gets DHCP, opens `http://10.42.0.1:5000/`.
- cassa-1 shows its own till on `http://127.0.0.1:5000/`, independent of
  its hotspot.
- The server Wi-Fi card is dedicated to the hotspot: install over
  Ethernet, or free the interface before re-running the script.
- If the card cannot do AP mode, use a travel router (or the venue
  router) and pass `--server-url http://<server-ip>:5000/` to the kiosk.

## 6. Printers

- Each till runs `posziona-printer` (socat) on TCP 9100 and writes to
  the local device: `/dev/usb/lp0` (USB), `/dev/ttyUSB0` (USB-serial,
  baud from `--printer-baud`, default 9600), `/dev/ttyACM0`.
- The POS server forwards the receipt to the bridge on the IP of the
  till that made the sale. No per-till printer configuration on the
  server is needed.
- Receipt width is the server setting: Admin → Printer → columns `32`
  for 58 mm paper (default in this setup) or `42` for 80 mm.
- Test without the server: `posziona-printer-test` prints a small
  ticket directly on this till's device (uses `/etc/conf.d/posziona-printer`;
  pass a device/baud to override: `posziona-printer-test /dev/ttyUSB0 19200`).
  From the UI, on each till, Admin → Settings → "Test print" prints on
  THAT till's printer.
- Garbage characters mean the wrong baud: re-run the setup with
  `--printer-baud 19200` (or 38400/115200), or try
  `posziona-printer-test /dev/ttyUSB0 19200` first.
- "No printer device" in `/var/log/posziona-printer.log`: check the
  cable, `dmesg | tail` (the kernel prints the adapter name, e.g.
  `ch341-uart converter now attached to ttyUSB0`), `lsusb`, and
  `ls -l /dev/ttyUSB* /dev/usb/lp*`. The CH340/PL2303/FTDI drivers are
  in the Alpine kernel; the bridge keeps rescanning every 5 s, so
  plugging the printer in after boot is fine.
- Xorg input needs udev on Alpine: the kiosk setup installs `eudev` and
  runs the official `setup-devd udev`. If the keyboard/mouse do not work
  in the window, check `rc-update show | grep udev` and reboot.

## 7. Operations

Update POSziona (server, explicit and pinned):

```sh
cd /opt/posziona
git fetch --tags && git checkout v0.5.0
venv/bin/pip install -q flask flask-cors pyserial
rc-service posziona restart
```

Kiosks only run the window: update the same checkout and restart the
window (reboot, or close it — the supervisor restarts it).

OS updates: `apk update && apk upgrade`, then `lbu commit -d` on
diskless systems, then reboot.

Backups: Admin → Backups keeps snapshots under
`/srv/posziona/backups` (same disk). Copy that folder to a USB disk
regularly; restore from Admin if needed.

Factory reset: diskless systems return to a clean OS on every reboot;
`lbu list-backup` / `lbu revert` restore an older configuration. Sys
systems are reinstalled normally.

Logs: server `/srv/posziona/logs/pos.log`; kiosk `~/logs/pos.log`;
printer bridge `/var/log/posziona-printer.log`.

## 8. Per l'operatore (italiano)

- Accendi la cassa e attendi la schermata di accesso (qualche decina di
  secondi all'avvio).
- Se vedi "Connessione al server…", attendi: si collega da sola.
  Se resta per più di un minuto, chiama il responsabile.
- Non chiudere la finestra e non premere tasti a caso.
- Per spegnere: premi il tasto di accensione (spegnimento pulito).
- Se lo scontrino non esce: controlla carta e cavo della stampante, poi
  usa "Stampa di prova" nelle impostazioni. La vendita è comunque
  registrata.
- Se la stampante stampa caratteri strani: avvisa il responsabile (baud
  sbagliato).

## 9. Live checklist (two real machines)

1. cassa-1 boots; the hotspot SSID appears on a phone; the window opens.
2. cassa-2 boots; joins the hotspot; the window opens; login works.
3. Sale on cassa-2 prints on cassa-2; cassa-1 sees it live (SSE).
   Sale on cassa-1 prints on cassa-1.
4. Printer off on cassa-2: the sale is saved, a toast appears; after
   powering it on, "Test print" works.
5. Reboot cassa-1 while cassa-2 is open: cassa-2 recovers when the
   server returns (reload if needed).
6. Pull the power on cassa-1: reboot, login, the sales are intact and a
   snapshot exists.
7. No internet: everything still works.
8. Diskless: reboot cassa-2, it returns clean, joins the hotspot and
   opens the window with no manual step.
9. Update cassa-1 to a new tag, restart the service; cassa-2 unaffected.

Record the results in `session.log`. Live gaps that the sandbox cannot
prove: Xorg/openbox on the real GPUs, AP mode on the specific Wi-Fi
cards, boot timings, and real ESC/POS output through the bridge.

## 10. Not included

Remote access/VPN (Tailscale/NetBird/WireGuard) is not part of this
setup: the hotspot covers the venue. If a till must connect from another
network later, see `docs/connection.md` C5 and pass a VPN URL to the
kiosk with `--server-url`.
