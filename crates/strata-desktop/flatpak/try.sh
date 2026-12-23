#!/usr/bin/env bash
# Installs the Flatpak it is given and starts it on a display of its own
# (flatpak.yml): no library is missing, the window comes and its page is
# drawn, and the data lies where the AppImage keeps it. The window's picture
# stays in flatpak-window.png.
set -euo pipefail

id=io.github.AntonZyuzin.Strata
if [ -z "${ON_A_DISPLAY:-}" ]; then
  export ON_A_DISPLAY=1
  exec xvfb-run -a -s '-screen 0 1280x800x24' dbus-run-session -- "$0" "$@"
fi

flatpak install --user --noninteractive "$1"
flatpak info --user --show-permissions "$id"
if flatpak run --user --command=ldd "$id" /app/bin/strata-desktop | grep 'not found'; then
  exit 1
fi

flatpak run --user "$id" > flatpak-app.log 2>&1 &
came=
for _ in $(seq 60); do
  sleep 1
  if xwininfo -root -tree | grep -q '"Gexogon"'; then came=1 && break; fi
done
sleep 8
import -window root flatpak-window.png
flatpak kill "$id" || true
cat flatpak-app.log
[ -n "$came" ] || { echo 'no window in a minute'; exit 1; }

colours=$(identify -format '%k' flatpak-window.png)
echo "colours in the window: $colours"
[ "$colours" -gt 16 ] || { echo 'the window is empty'; exit 1; }

data="${XDG_DATA_HOME:-$HOME/.local/share}/app.strata.desktop"
ls -la "$data"
