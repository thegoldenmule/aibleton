#!/usr/bin/env bash
#
# Provision this Mac for the shared Ableton environment. Idempotent, safe to re-run, safe on
# a freshly wiped machine. Non-interactive: it never prompts, it prints what you must do by
# hand and why it will not do it for you.
#
#   ./bootstrap.sh [--skip-brew] [--skip-hit] [--prefs] [--projects DIR]
#
#   --skip-brew     Don't run brew bundle.
#   --skip-hit      Don't build the Hit plugin from plugins/hit.
#   --prefs         Also run deploy-prefs.sh at the end. Live must be quit.
#   --projects DIR  Projects root to create. Default ~/Music/Ableton/Projects.
#
# What it will NOT do: install Homebrew (needs a sudo password — it prints the command),
# pair Syncthing devices (needs your consent on both machines), or install a licensed plug-in.
#
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
REPO="$(cd "$ROOT/../.." && pwd)"
. "$HERE/common.sh"

SKIP_BREW=0
SKIP_HIT=0
PREFS=0
PROJECTS="${ABLETON_PROJECTS:-$HOME/Music/Ableton/Projects}"

usage() {
  sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-brew) SKIP_BREW=1; shift ;;
    --skip-hit) SKIP_HIT=1; shift ;;
    --prefs) PREFS=1; shift ;;
    --projects) PROJECTS="$2"; shift 2 ;;
    -h|--help) usage ;;
    -*) echo "unknown flag: $1" >&2; usage ;;
    *) echo "unexpected argument: $1" >&2; usage ;;
  esac
done

# ---------------------------------------------------------------- homebrew
log "Homebrew"
if command -v brew >/dev/null 2>&1; then
  skip "already installed ($(brew --version | head -1))"
else
  die "Homebrew is not installed. It needs a sudo password, so this script will not install it:

  /bin/bash -c \"\$(curl -fsSL https://raw.githubusercontent.com/Homebrew/brew/HEAD/install.sh)\"

then re-run this script."
fi

# ---------------------------------------------------------------- packages
if [ "$SKIP_BREW" = 1 ]; then
  log "packages"
  skip "--skip-brew"
else
  log "brew bundle"
  if brew bundle check --file="$ROOT/Brewfile" >/dev/null 2>&1; then
    skip "Brewfile already satisfied"
  else
    brew bundle --file="$ROOT/Brewfile"
  fi
fi

# ---------------------------------------------------------------- syncthing
log "syncthing"
if ! command -v syncthing >/dev/null 2>&1; then
  die "syncthing is not on PATH after brew bundle — check 'brew bundle check --file=$ROOT/Brewfile'"
fi
if brew services list 2>/dev/null | awk '$1=="syncthing" {print $2}' | grep -q '^started$'; then
  skip "service already started"
else
  brew services start syncthing
fi
i=1
while [ "$i" -le 15 ]; do
  curl -fsS -o /dev/null http://127.0.0.1:8384/ 2>/dev/null && break
  [ "$i" = 15 ] && die "syncthing did not answer on http://127.0.0.1:8384 — check 'brew services list'"
  i=$((i + 1))
  sleep 1
done
printf '    UI: http://127.0.0.1:8384\n'
# Printing our own id is not automating pairing: you still ferry it across and consent on
# both ends. It just saves a trip through Actions > Show ID.
# `device-id` is the 2.x subcommand; `--device-id` was the 1.x flag. Try both.
ID="$(syncthing device-id 2>/dev/null || syncthing --device-id 2>/dev/null || true)"
if [ -n "$ID" ]; then
  printf '    this machine: %s\n' "$ID"
else
  printf '    device id: Actions > Show ID in the UI\n'
fi

# ---------------------------------------------------------------- projects root
log "projects root"
if [ -d "$PROJECTS" ]; then
  skip "$PROJECTS exists"
else
  mkdir -p "$PROJECTS"
  printf '    created %s\n' "$PROJECTS"
fi

# ---------------------------------------------------------------- Hit
# Not a vendor plug-in: it is built from plugins/hit in this repo. Without it, every synced
# set that uses Hit opens with a disabled-plugin placeholder.
log "Hit plugin"
if [ "$SKIP_HIT" = 1 ]; then
  skip "--skip-hit"
elif [ ! -d "$REPO/plugins/hit" ]; then
  skip "no $REPO/plugins/hit — run this from a checkout to build Hit"
elif [ -d "$HOME/Library/Audio/Plug-Ins/VST3/Hit.vst3" ] \
  && [ -d "$HOME/Library/Audio/Plug-Ins/Components/Hit.component" ]; then
  skip "Hit.vst3 and Hit.component already installed"
else
  ( cd "$REPO" && bun run hit:configure && bun run hit:build && bun run hit:install )
fi

# ---------------------------------------------------------------- by hand
log "pair the devices, then add the three folders (syncthing.md)"
sed -n '/^## Pairing/,/^## Ignore/p' "$ROOT/syncthing.md" | sed '$d'

log "plug-ins (plugins.md)"
cat "$ROOT/plugins.md"

log "next"
cat <<EOF
    1. Pair, then add the three folders from syncthing.md on BOTH machines. Read the staged
       first-sync section before sharing anything — this machine must not merge into the
       other one.
    2. Verify convergence, then:
         bun run ableton-env:discover
       Commit the report and diff it against the other machine's.
    3. Quit Live, then seed the preferences:
         bun run ableton-env:deploy-prefs
    4. Set the audio device, buffer size and MIDI ports in Live. They never carry over.
EOF

if [ "$PREFS" = 1 ]; then
  "$HERE/deploy-prefs.sh"
fi
