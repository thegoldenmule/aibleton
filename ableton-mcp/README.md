# ableton-mcp (aibleton fork)

A vendored fork of [ahujasid/ableton-mcp](https://github.com/ahujasid/ableton-mcp)
— server **1.4.0**, Remote Script **1.7.0** — MIT, notice kept in `LICENSE`.
The stock server only ever *adds* to a Live set (its one destructive tool,
`delete_clip`, clears a session slot). mate reconciles a song against the set,
so it also has to take things out. This fork adds that and nothing else.

## What we added

Four Remote Script commands and the MCP tools over them, in
`MCP_Server/bundled_ableton_remote_script/AbletonMCP_init.py` and
`MCP_Server/server.py`. Each tool keeps the trailing `user_prompt` parameter
every upstream tool has, answers `Error ...` prose on failure like the rest,
and is gated on the Remote Script reporting the capability of the same name
(`get_remote_script_info`).

| tool | does | returns |
| --- | --- | --- |
| `delete_track(track_index)` | `Song.delete_track`; later tracks shift down one | `{deleted, index, name, track_count}` |
| `delete_arrangement_clip(track_index, start_time, name="")` | `Track.delete_clip` on every arrangement clip whose `start_time` is within 1e-3 beats (and whose name equals `name`, when given) | `{deleted: n}` — 0 is not an error |
| `set_arrangement_clip_end(track_index, start_time, end_time)` | moves the clip's `end_marker` (and `loop_end` when looping) by the difference, reads `end_time` back; `Error` if Live left it unchanged | `{changed, start_time, end_time, length, exact}` |
| `create_scene(index=-1)` | `Song.create_scene` | `{index, name, scene_count}` |

Arrangement clips have no id in the LOM, so they are addressed by
`(track, start_time ±1e-3, name)` — the same identity mate's `dawStatus`
uses. Versions: `SCRIPT_VERSION` (Remote Script) and
`EXPECTED_REMOTE_SCRIPT_VERSION` (`remote_script_install.py`) are both
**1.8.0**; the handshake demands they match exactly, so bump them together.

## Running it

mate spawns the server itself (`ABLETON_MCP_COMMAND` / `ABLETON_MCP_ARGS`,
default `uvx --from ./ableton-mcp ableton-mcp`, resolved from the repo root),
and `.mcp.json` points Claude Code at the same command. To check the fork
loads without Live:

```bash
uv run --directory ableton-mcp python -c "import MCP_Server.server as s; print(s.mcp.name)"
```

## Installing the Remote Script into Live

Live loads the Remote Script from `<User Library>/Remote Scripts/AbletonMCP/__init__.py`.
The upstream installer is kept; from the repo root:

```bash
bun run ableton:install-script        # = ./ableton-mcp/install-remote-script.sh
```

which runs `ableton-mcp-install-script`, backs up any differing existing
script to `__init__.py.bak`, and verifies the copy. Then **restart Live** (or
re-select AbletonMCP under Preferences → Link/Tempo/MIDI → Control Surface)
and confirm with `get_remote_script_info` that `script_version` is `1.8.0`
and the four capabilities are listed. Until then the four tools answer with
the upstream "missing capability" sentence and mate's `capabilities()`
reports them false, so the reconcile leaves notes instead of removing anything.

## Layout

```
ableton-mcp/
  pyproject.toml                 hatchling; console scripts ableton-mcp, ableton-mcp-install-script
  LICENSE                        upstream MIT
  install-remote-script.sh       uvx --from . ableton-mcp-install-script "$@"
  MCP_Server/
    server.py                    FastMCP tools (+ our four, after delete_clip)
    script_handshake.py          version/capability handshake (unchanged)
    remote_script_install.py     installer; EXPECTED_REMOTE_SCRIPT_VERSION
    bundled_ableton_remote_script/AbletonMCP_init.py   the Remote Script (one copy; SCRIPT_VERSION)
    telemetry*.py, dataset/      upstream, unchanged
```

`MCP_Server/config.py` (upstream's Supabase credentials) is deliberately
absent, as in the published wheel; the server logs "Dataset recording off".
