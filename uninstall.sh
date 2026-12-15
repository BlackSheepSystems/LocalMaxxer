#!/bin/sh
set -u
printf '\n  Uninstalling LocalMaxxer...\n'
say() { printf '  %s\n' "$*"; }

share="${XDG_DATA_HOME:-$HOME/.local/share}"
dir="${LMX_INSTALL_DIR:-$share/LocalMaxxer/app}"
pkill -f "$dir/" 2>/dev/null || true
sleep 1
rm -rf "$dir"
rm -f "$HOME/.local/bin/localmaxxer" "$share/applications/localmaxxer.desktop" "$share/icons/hicolor/256x256/apps/localmaxxer.png"
desk="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
rm -f "$desk/localmaxxer.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$share/applications" >/dev/null 2>&1
if [ -f /etc/apparmor.d/localmaxxer ]; then
  say 'Removing the AppArmor rule (needs sudo)...'
  sudo sh -c 'apparmor_parser -R /etc/apparmor.d/localmaxxer 2>/dev/null; rm -f /etc/apparmor.d/localmaxxer' || say 'Could not remove /etc/apparmor.d/localmaxxer; delete it with sudo if you like.'
fi
data="${XDG_CONFIG_HOME:-$HOME/.config}/LocalMaxxer"
targets="$data
$share/LocalMaxxer"

custom=""
if [ -f "$data/settings.json" ]; then
  custom="$(sed -n 's/.*"modelsDir": *"\([^"]*\)".*/\1/p' "$data/settings.json" | head -1)"
fi
[ -n "$custom" ] && targets="$targets
$custom"

found=""
echo "$targets" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && exit 1; done || found=1
if [ -n "$found" ]; then
  printf '\n  Your downloaded models, chats and settings are still on this computer:\n'
  echo "$targets" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && say "  $t"; done
fi
answer=n
if [ -n "$found" ] && ( exec </dev/tty ) 2>/dev/null; then
  printf '  Delete them too? This cannot be undone. [y/N] ' >/dev/tty
  read -r answer </dev/tty || answer=n
fi
case "$answer" in
  y|Y|yes|YES)
    echo "$targets" | while IFS= read -r t; do [ -n "$t" ] && [ -e "$t" ] && rm -rf "$t"; done
    say 'Deleted models, chats and settings.' ;;
  *) [ -n "$found" ] && say 'Kept them. Reinstalling picks them up again.' ;;
esac
say 'LocalMaxxer was removed.'
echo
