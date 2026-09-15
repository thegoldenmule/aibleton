# Shared by every script in this directory. Sourced, never executed.
#
# Floor is bash 3.2 — /bin/bash on macOS, and machine two may have no Homebrew the first
# time bootstrap.sh runs. No associative arrays, no mapfile, no ${var^^}.

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
skip() { printf '    skip: %s\n' "$*"; }
warn() { printf '\033[1;33m    %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m%s\033[0m\n' "$*" >&2; exit 1; }

ABLETON_PREFS_ROOT="${ABLETON_PREFS_ROOT:-$HOME/Library/Preferences/Ableton}"

# The one Live preferences directory, e.g. "Live 12.4.5". $LIVE_PREFS_DIR overrides.
# With more than one present and nothing set we refuse rather than pick: the highest
# version number is not necessarily the Live you run. Machine two has three.
live_prefs_dir() {
  if [ -n "${LIVE_PREFS_DIR:-}" ]; then
    [ -d "$ABLETON_PREFS_ROOT/$LIVE_PREFS_DIR" ] \
      || die "no such prefs dir: $ABLETON_PREFS_ROOT/$LIVE_PREFS_DIR"
    printf '%s\n' "$ABLETON_PREFS_ROOT/$LIVE_PREFS_DIR"
    return
  fi
  found="$(ls -1d "$ABLETON_PREFS_ROOT"/Live\ * 2>/dev/null || true)"
  [ -n "$found" ] \
    || die "no Live preferences under $ABLETON_PREFS_ROOT — has Live ever run on this machine?"
  if [ "$(printf '%s\n' "$found" | wc -l | tr -d ' ')" != 1 ]; then
    die "more than one Live prefs dir:
$found
re-run with LIVE_PREFS_DIR='Live 12.4.5'"
  fi
  printf '%s\n' "$found"
}

# Live rewrites Preferences.cfg and Library.cfg whenever a preference changes and again on
# quit, so the on-disk file is a moving target and is not authoritative until Live exits.
# Refuse in both directions.
#
# Deliberately `pgrep -x Live`, not `pgrep -f Ableton`: the latter matches any command line
# mentioning the app bundle — an ls, an editor — and would refuse for no reason.
require_live_closed() {
  pids="$(pgrep -x Live 2>/dev/null || true)"
  [ -z "$pids" ] || die "Ableton Live is running (pid $(echo $pids)). Quit it and re-run —
Live rewrites its preferences on quit, so anything captured now is discarded and anything
deployed now is overwritten."
}
