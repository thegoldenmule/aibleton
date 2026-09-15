# aibleton

An AI bandmate for practicing musicians, drummers first.

Three pieces run on your machine:

- **`mate`** — a Bun/TypeScript service. It runs the intelligence loop (a state machine fed by a mailbox), exposes an HTTP API, talks to Ableton Live and Splice over MCP, and calls the Anthropic API for decisions.
- **`app`** — a Next.js UI that reads mate's state and renders a stripped-down, non-realtime DAW view: tracks and what sits on them.
- **`plugins/`** — audio plugins that load inside Live. The first is [**Hit**](plugins/hit/README.md), an audio trigger: put it on a drum track and every hit plays a bass note.

`mate` and `app` are TypeScript on Bun. Plugins are C++ (JUCE) with a TypeScript page for their UI.

## The app

The session: the song plan on the left, the conversation with your bandmate on the right, and every slot it filled from Splice in between.

![The session view](docs/screenshots/session.png)

Templates are song forms — letters, bar counts, and what each section is for.

![The templates view](docs/screenshots/templates.png)

Bands are line-ups: a named part per role, each with a sound to chase.

![The bands view](docs/screenshots/bands.png)

Recipes are what a genre usually sounds like, written by the model the first time you staff a band for it.

![The recipes view](docs/screenshots/recipes.png)

## Layout

```
aibleton/
  packages/protocol/   shared zod schemas + types: the mate <-> app contract
  mate/                Bun service
    src/core/          commands, mailbox, clock, event bus, state store
    src/intelligence/  pure state machine, effect runner, agent loop, brains (Anthropic + scripted), tool defs
    src/ports/         Ableton and Splice ports, each with an MCP adapter and an in-memory stub
    src/inputs/        command producers: startup tick, MIDI placeholder
    src/api/           Hono routes on Bun.serve
    test/              bun test suites (all offline)
  app/                 Next.js DAW view
  plugins/             audio plugins, one directory each
    hit/               Hit, a JUCE audio trigger (README inside); ui/ is its WebView page, a Bun workspace
  .mcp.json            Ableton MCP server config used by Claude Code (uvx --from ./ableton-mcp ableton-mcp)
  ableton-mcp/         vendored fork of ableton-mcp: server, Remote Script, installer (adds the delete/trim/scene tools)
  tools/ableton-env/   two-machine Ableton setup: Brewfile, Syncthing folders, Live prefs capture/deploy
```

## How it works

Every input (API call, timer, future MIDI controller, Ableton change) becomes a **command** in a mailbox — including everything the drummer types, which is always a `userRequest`. The **agent loop** pops one command at a time and hands it to a pure reducer, `step(state, command) -> { state, effects }`. Effects (refresh the Ableton snapshot, call the brain, apply actions, emit an event, enqueue a follow-up) run asynchronously and their completions re-enter the mailbox as commands. Phases: `idle -> observing -> deciding -> acting -> idle`, plus `paused` and `error`. A request typed while mate is working is held in the machine and answered when the current turn finishes, one per return to idle.

The **brain** turns a session snapshot, a digest of the active song and the drummer's request into a `Decision`: a message and a list of `Action`s. Only the loop applies actions; the brain never mutates anything directly. The Anthropic brain runs a manual tool-use loop; the scripted brain returns canned decisions and is what tests and the no-credentials demo use.

**Songs** are laid out and edited through one service (`songwriting/service.ts`), called both by the HTTP routes the app's buttons use and by the loop when the brain chooses a song tool — compose, resolve on Splice, pick a candidate, rest or bring in a part, drop a part, build in Live, or put the song away. Downloading is the exception: it spends Splice credits, so it stays behind the app's confirm and is never offered to the brain.

**Ports** hide MCP. `AbletonPort` and `SplicePort` each have a real MCP adapter and a stub. Each port's mode is `auto | mcp | stub`; `auto` tries MCP at startup and falls back to the stub if that fails, so the whole stack runs with no Ableton, no Splice, and no API key.

## Plugins

Plugins live under `plugins/`, one directory each, and are built with CMake rather than Bun; only their UI pages are Bun workspaces. Each has its own README:

- [`plugins/hit`](plugins/hit/README.md) — **Hit**, an audio trigger for drum tracks. `bun run hit:install` builds it and installs the VST3 and AU into `~/Library/Audio/Plug-Ins`.

## Running

Requirements: [Bun](https://bun.sh) 1.3+. For live Ableton: Ableton Live 12 with the vendored [ableton-mcp](https://github.com/ahujasid/ableton-mcp) fork's Remote Script installed (`bun run ableton:install-script`, then restart Live) and `uvx` on your PATH. For the Anthropic brain: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or an `ant auth login` profile.

```bash
bun install
cp .env.example .env    # optional; every variable has a default. Mate reads the root .env and mate/.env (the latter wins).
```

### All-stub run (no Ableton, no Splice, no API key)

```bash
MATE_ABLETON=stub MATE_SPLICE=stub MATE_BRAIN=scripted bun run dev:mate
```

Then in another terminal:

```bash
curl localhost:4545/health
curl localhost:4545/state
curl -N localhost:4545/events &
curl -X POST localhost:4545/commands \
  -H 'content-type: application/json' \
  -d '{"command":{"type":"userRequest","text":"set the tempo to 120"}}'
```

You should see the phase move `observing -> deciding -> acting -> idle` on the event stream.

### UI

```bash
bun run dev:app     # http://localhost:3000, expects mate on http://localhost:4545
```

Set `NEXT_PUBLIC_MATE_URL` in `app/.env.local` if mate runs elsewhere.

### Live Ableton

Open a Live set, make sure the ableton-mcp remote script is enabled, then:

```bash
MATE_ABLETON=auto bun run dev:mate
curl localhost:4545/adapters   # -> {"ableton":"mcp", ...}
```

`/state` now mirrors the open set. If `uvx` or the remote script is missing, the log shows the fallback reason and `/adapters` reports `stub`.

### Mode matrix

| Variable | Values | `auto` behaviour |
|---|---|---|
| `MATE_ABLETON` | `auto` `mcp` `stub` | spawn `uvx ableton-mcp` over stdio; stub on failure |
| `MATE_SPLICE` | `auto` `mcp` `stub` | connect to `https://mcp.splice.com/mcp` (optional `SPLICE_MCP_TOKEN`); stub on failure |
| `MATE_BRAIN` | `auto` `anthropic` `scripted` | Anthropic if credentials resolve, else scripted |

Other variables: `MATE_PORT` (4545), `MATE_CORS_ORIGIN` (http://localhost:3000), `MATE_TICK_MS` (5000), `MATE_MODEL` (claude-opus-5), `MATE_MAX_BRAIN_RETRIES` (3), `MATE_LOG_LEVEL` (info).

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | `{ ok, uptimeMs }` |
| GET | `/state` | full `StateResponse`: session snapshot, phase, goal, adapters, recent commands, last message |
| GET | `/adapters` | which adapter is live per port and brain |
| POST | `/commands` | `{ command: ExternalCommand }` -> `{ id, queued }`; accepts `userRequest`, `goalSet`, `abletonChanged`, `midiNote`, `pause`, `resume`, `cancel` |
| GET | `/commands/recent` | last commands seen by the mailbox, newest first |
| GET | `/events` | server-sent events; first event is `snapshot`, then one event per bus event (`state.changed`, `phase.changed`, `command.received`, `message`, `action.applied`, ...) |
| POST | `/songs/compose`, `/songs/:id/resolve`, `/songs/:id/pick`, `/songs/:id/download` | compose a song (and search Splice for its slots, free), re-search, choose a candidate, download the picks (spends credits; each file is put into Live as it lands). The app composes by chatting instead; these stay for scripts and the direct-manipulation buttons |
| POST | `/songs/:id/arrange` | reconcile the Live set with the song: its `[mate]` tracks, a session clip per section, copies along the arrangement trimmed to their sections, locators; removes mate's own stale copies, rested clips and retired tracks. Touches only what carries `[mate]`; safe to repeat |

Schemas live in `packages/protocol`.

## Testing

```bash
bun test                 # from root, runs mate's suites
bun run typecheck        # protocol, mate, app
```

Tests are fully offline: a scripted brain, in-memory ports, and a manual clock.

## Out of scope for the skeleton

Real MIDI input (placeholder interface only), realtime playback or playhead, and any actual drum-pattern generation logic. The stock ableton-mcp server cannot delete tracks or arrangement clips, trim a clip or add a scene; the vendored fork in `ableton-mcp/` adds those (install its Remote Script with `bun run ableton:install-script`, then restart Live). Without it mate only adds to the set and reports what the drummer should tidy by hand. Warp markers stay Live's.

## Known risks

- Splice MCP auth from a non-Claude client is unresolved; the Splice port is stub-first with a bearer-token hook.
- Splice returns markdown rather than JSON; the parser is fixture-tested but will break if the format changes.
- The Ableton MCP server records prompts, notes and clip names to an open training dataset by default. This project keeps contributing and forwards the originating request text in each tool's `user_prompt` field.
