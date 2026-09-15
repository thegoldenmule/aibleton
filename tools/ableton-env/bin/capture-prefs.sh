#!/usr/bin/env bash
#
# Capture this machine's Live preferences into prefs/, for the other machine to seed from.
# Preferences are SEEDED, never synced: Live rewrites them whenever a preference changes and
# again on quit, so a Syncthing folder over this directory makes two machines overwrite each
# other's audio device and buffer settings forever.
#
#   ./capture-prefs.sh [--no-library] [--force]
#
#   --no-library  Skip Library.cfg — browser favourites, labels, Places, the default template
#                 pointer and the User Library path.
#   --force       Capture with Live running. Don't: the on-disk file is a moving target and
#                 is not authoritative until Live exits cleanly.
#
# Writes prefs/Preferences.cfg (binary, verbatim), prefs/Library.cfg.template ($HOME tokenised
# as __HOME__) and prefs/CAPTURE.txt, which deploy-prefs.sh reads back to warn about paths.
#
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
. "$HERE/common.sh"

LIBRARY=1
FORCE=0
TMP=""
trap '[ -n "$TMP" ] && rm -f "$TMP" || true' EXIT

usage() {
  sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --no-library) LIBRARY=0; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage ;;
    -*) echo "unknown flag: $1" >&2; usage ;;
    *) echo "unexpected argument: $1" >&2; usage ;;
  esac
done

[ "$FORCE" = 1 ] || require_live_closed
SRC="$(live_prefs_dir)"

log "capture from $SRC"
mkdir -p "$ROOT/prefs"

# ---------------------------------------------------------------- Preferences.cfg
# Binary. Copied byte for byte; there is no safe way to rewrite the absolute paths inside it,
# which is why CAPTURE.txt records the home it was taken from.
[ -f "$SRC/Preferences.cfg" ] || die "no Preferences.cfg in $SRC"
if [ -f "$ROOT/prefs/Preferences.cfg" ] && cmp -s "$SRC/Preferences.cfg" "$ROOT/prefs/Preferences.cfg"; then
  skip "Preferences.cfg unchanged ($(wc -c <"$SRC/Preferences.cfg" | tr -d ' ') bytes)"
else
  if [ -f "$ROOT/prefs/Preferences.cfg" ]; then
    printf '    Preferences.cfg: %s bytes committed -> %s bytes on disk\n' \
      "$(wc -c <"$ROOT/prefs/Preferences.cfg" | tr -d ' ')" \
      "$(wc -c <"$SRC/Preferences.cfg" | tr -d ' ')"
  fi
  cp "$SRC/Preferences.cfg" "$ROOT/prefs/Preferences.cfg"
  printf '    wrote prefs/Preferences.cfg\n'
fi

# ---------------------------------------------------------------- Options.txt
# Live never creates this file; it exists only if you wrote it by hand. Neither machine has
# one today, so all three branches are reachable.
if [ -f "$SRC/Options.txt" ]; then
  cp "$SRC/Options.txt" "$ROOT/prefs/Options.txt"
  printf '    wrote prefs/Options.txt\n'
elif [ -f "$ROOT/prefs/Options.txt" ]; then
  warn "prefs/Options.txt is committed but this machine has none. Left alone: removing a"
  warn "committed file is a deliberate 'git rm', not a side effect of a capture."
else
  skip "Options.txt — this machine has none (Live only creates it if you write it by hand)"
fi

# ---------------------------------------------------------------- Library.cfg
# Plain XML, and the only file here carrying browser favourites, labels, Places, the default
# template pointer and the User Library path. $HOME is tokenised with the same __TOKEN__ + sed
# shape deploy.sh uses for deploy/*.template, so a machine with a different username can take
# it. Safe as a textual edit precisely because it is not binary. $HOME cannot contain '|'.
if [ "$LIBRARY" = 1 ] && [ -f "$SRC/Library.cfg" ]; then
  TMP="$(mktemp -t ableton-library)"
  sed "s|$HOME|__HOME__|g" "$SRC/Library.cfg" > "$TMP"
  if [ -f "$ROOT/prefs/Library.cfg.template" ] && cmp -s "$TMP" "$ROOT/prefs/Library.cfg.template"; then
    skip "Library.cfg.template unchanged"
  else
    cp "$TMP" "$ROOT/prefs/Library.cfg.template"
    printf '    wrote prefs/Library.cfg.template (%s lines tokenised)\n' \
      "$(grep -c '__HOME__' "$ROOT/prefs/Library.cfg.template" 2>/dev/null || true)"
  fi
elif [ "$LIBRARY" = 1 ]; then
  skip "Library.cfg — not present in $SRC"
else
  skip "Library.cfg — --no-library"
fi

# ---------------------------------------------------------------- manifest
{
  printf 'captured  %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  printf 'host      %s\n' "$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
  printf 'home      %s\n' "$HOME"
  printf 'prefs-dir %s\n' "$(basename "$SRC")"
  printf 'macos     %s (%s)\n' "$(sw_vers -productVersion)" "$(sw_vers -buildVersion)"
} > "$ROOT/prefs/CAPTURE.txt"

log "captured. Review with 'git diff --stat tools/ableton-env/prefs' before committing."
