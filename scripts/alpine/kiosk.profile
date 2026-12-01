# Posziona kiosk: start the graphical till on tty1 only.
# Installed by scripts/alpine/setup-posziona.sh as /home/kiosk/.profile.
if [ -z "$DISPLAY" ] && [ "$(tty)" = "/dev/tty1" ]; then
    exec startx
fi
