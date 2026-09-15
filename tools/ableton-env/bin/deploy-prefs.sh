#!/usr/bin/env bash
#
# Seed this machine's Live preferences from prefs/. Run once per machine, with Live quit,
# after Live has started at least once so its preferences directory exists.
#
#   ./deploy-prefs.sh [--no-library] [--dry-run] [--force]
#
#   --no-library  Keep this machine's browser favourites, labels and Places; write only
#                 Preferences.cfg.
#   --dry-run     Print what would change; write and back up nothing.
#   --force       Deploy with Live running. It will be undone the moment you quit.
#
# Every file it replaces is copied to <name>.bak.<timestamp> beside the original first.
# This is NOT a routine step. Preferences.cfg carries this machine's audio device, sample
# rate, buffer size, channel config, MIDI port enablement and control-surface slots, so every
# deploy resets them again. Treat it as a bootstrap action for a new or rebuilt machine.
#
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
. "$HERE/common.sh"

LIBRARY=1
DRY_RUN=0
FORCE=0

usage() {
  sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --no-library) LIBRARY=0; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage ;;
    -*) echo "unknown flag: $1" >&2; usage ;;
    *) echo "unexpected argument: $1" >&2; usage ;;
  esac
done

[ "$FORCE" = 1 ] || require_live_closed
DEST="$(live_prefs_dir)"
STAMP="$(date '+%Y%m%d-%H%M%S')"
TMP=""
trap '[ -n "$TMP" ] && rm -f "$TMP" || true' EXIT

# Preferences.cfg is binary and holds absolute paths — User Library, plug-in folders, recent
# sets. Captured under a different home, some of those land wrong and can only be fixed inside
# Live. Say so rather than pretend.
CAPTURED_HOME=""
[ -f "$ROOT/prefs/CAPTURE.txt" ] && CAPTURED_HOME="$(sed -n 's/^home  *//p' "$ROOT/prefs/CAPTURE.txt")"
if [ -n "$CAPTURED_HOME" ] && [ "$CAPTURED_HOME" != "$HOME" ]; then
  warn "captured under $CAPTURED_HOME, deploying to $HOME."
  warn "Library.cfg is rewritten for this machine; Preferences.cfg is binary and cannot be."
  warn "Check Preferences > Library and Preferences > Plug-Ins once Live is up."
fi

# install <src> <name>: skip when identical, else back up and replace. The backup is
# unconditional and comes first. cmp before backup is what makes a second run a no-op.
install_pref() {
  src="$1"; name="$2"; dst="$DEST/$2"
  if [ ! -f "$src" ]; then skip "$name — not in prefs/"; return 0; fi
  if [ -f "$dst" ] && cmp -s "$src" "$dst"; then skip "$name already matches prefs/"; return 0; fi
  if [ "$DRY_RUN" = 1 ]; then printf '    would write %s\n' "$dst"; return 0; fi
  if [ -f "$dst" ]; then
    cp -p "$dst" "$dst.bak.$STAMP"
    printf '    backed up %s -> %s\n' "$name" "$name.bak.$STAMP"
  fi
  cp "$src" "$dst"
  printf '    wrote %s\n' "$dst"
}

log "deploy into $DEST"
install_pref "$ROOT/prefs/Preferences.cfg" Preferences.cfg
install_pref "$ROOT/prefs/Options.txt" Options.txt

# Rendered, not copied — the same sed-a-template shape as deploy.sh's render().
if [ "$LIBRARY" = 1 ] && [ -f "$ROOT/prefs/Library.cfg.template" ]; then
  TMP="$(mktemp -t ableton-library)"
  sed "s|__HOME__|$HOME|g" "$ROOT/prefs/Library.cfg.template" > "$TMP"
  install_pref "$TMP" Library.cfg
elif [ "$LIBRARY" = 1 ]; then
  skip "Library.cfg.template — not in prefs/"
else
  skip "Library.cfg — --no-library"
fi

log "set these by hand; they do not carry between machines"
cat <<'EOF'
    Preferences > Audio        driver, in/out device, sample rate, buffer size, channels
    Preferences > Link/MIDI    which ports are enabled for Track / Sync / Remote, and the
                               control-surface slots
    Preferences > Library      confirm the User Library path is this machine's
    Preferences > Plug-Ins     confirm the VST3/AU folders resolve
    Preferences > File/Folder  the decoding cache location, and the Max application path

    Carried over: key mappings, warp defaults, record/quantise, theme, browser behaviour,
    and from Library.cfg the favourites, labels, Places and default-template pointer.
    Replaced files are beside the originals as *.bak.<timestamp>.
EOF
