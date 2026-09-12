#!/usr/bin/env sh
# Installs (or updates) the fork's AbletonMCP Remote Script into Live's User Library,
# then tells you to restart Live. Pass --list-targets to only print where it would go,
# or --target <dir> to choose the Remote Scripts directory yourself.
set -eu
cd "$(dirname "$0")"
exec uvx --from . ableton-mcp-install-script "$@"
