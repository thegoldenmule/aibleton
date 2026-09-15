#!/usr/bin/env bash
# Builds Hit in Release and installs the VST3 and AU into ~/Library/Audio/Plug-Ins.
#
#   plugins/hit/install.sh [--validate] [--debug]
#
# --validate  run pluginval (strictness 5) on both bundles and auval afterwards
# --debug     build Debug instead of Release (same install locations)
#
# Needs cmake and ninja (brew install cmake ninja) and bun (for the editor page).
# pluginval is only needed with --validate (brew install --cask pluginval).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
config=Release
validate=0
for arg in "$@"; do
  case "$arg" in
    --validate) validate=1 ;;
    --debug) config=Debug ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done
build="$here/build-$(echo "$config" | tr '[:upper:]' '[:lower:]')"

for tool in cmake ninja bun; do
  command -v "$tool" >/dev/null || { echo "missing: $tool (brew install cmake ninja; bun from bun.sh)" >&2; exit 1; }
done

echo "==> configuring ($config) in $build"
cmake -S "$here" -B "$build" -G Ninja -DCMAKE_BUILD_TYPE="$config" -DHIT_BUILD_TESTS=OFF >/dev/null

echo "==> building Hit (VST3, AU, Standalone); the build copies the bundles into ~/Library/Audio/Plug-Ins"
cmake --build "$build" --target Hit_VST3 Hit_AU Hit_Standalone

vst3="$HOME/Library/Audio/Plug-Ins/VST3/Hit.vst3"
au="$HOME/Library/Audio/Plug-Ins/Components/Hit.component"
[ -d "$vst3" ] || { echo "VST3 not found at $vst3" >&2; exit 1; }
[ -d "$au" ] || { echo "AU not found at $au" >&2; exit 1; }

# macOS caches the list of Audio Units; a rebuilt component is only seen after this.
killall -9 AudioComponentRegistrar 2>/dev/null || true

if [ "$validate" = 1 ]; then
  pv=/Applications/pluginval.app/Contents/MacOS/pluginval
  [ -x "$pv" ] || { echo "pluginval not found at $pv (brew install --cask pluginval)" >&2; exit 1; }
  echo "==> pluginval VST3"; "$pv" --strictness-level 5 --validate "$vst3" | tail -1
  echo "==> pluginval AU";   "$pv" --strictness-level 5 --validate "$au" | tail -1
  echo "==> auval";          auval -strict -v aufx 'Hit!' GldM | tail -3
fi

cat <<MSG

Installed:
  $vst3
  $au
  $build/Hit_artefacts/$config/Standalone/Hit.app

In Ableton Live: quit and relaunch Live (it never reloads a rebuilt plugin), then
Settings > Plug-Ins: enable Audio Units and the VST3 system folder, and Rescan.
Hit is listed under Golden Mule. Use the VST3 if you want its MIDI output.
MSG
