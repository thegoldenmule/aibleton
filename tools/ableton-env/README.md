# Two Macs, one Ableton

`Constantine` (the dev box) and `Benjamin's MacBook Pro (2)` (the one with the music on it)
should feel like one environment. There is no single tool that does this, so the work splits
three ways by mechanism:

```
continuous sync   User Library, projects, ~/Splice   Syncthing, peer to peer on the LAN
provisioning      apps and plugins                   Brewfile + plugins.md, per machine
seed once         Live preferences                   capture-prefs.sh / deploy-prefs.sh
```

The distinction that matters most: **preferences are seeded, never synced.** Live rewrites
`Preferences.cfg` and `Library.cfg` whenever a preference changes and again on quit, so a
Syncthing folder over them makes the two machines overwrite each other's audio device and
buffer settings indefinitely. Everything in `prefs/` is copied deliberately, once, by hand.

Machine two is the source of truth. Constantine is nearly a fresh install — which is exactly
why the first sync is staged rather than symmetric; see `syncthing.md`.

## First time, on each machine

Machine two is the source of truth and its setup is ordered and mostly manual — it has
its own walkthrough in [MACHINE-TWO.md](MACHINE-TWO.md). Read that rather than this
section when setting up the MacBook Pro.

```bash
bun run ableton-env:discover --write     # commit the report; the diff is the work
bun run ableton-env:bootstrap            # brew bundle, syncthing, projects root, Hit
```

`bootstrap.sh` is idempotent and non-interactive: it never prompts, it prints what you have to
do by hand. It will not install Homebrew (that needs a sudo password) and it will not pair
Syncthing devices (that needs your consent on both ends). Then follow `syncthing.md` — the
folder set and the staged first sync — and finally:

```bash
# on machine two, with Live quit
bun run ableton-env:capture-prefs
# here, with Live quit
bun run ableton-env:deploy-prefs
```

## Every time the preferences change

Re-run `capture-prefs.sh` on machine two and commit the diff. Deploying is **not** a routine
step: `Preferences.cfg` carries this machine's audio device, buffer size, channel config, MIDI
port enablement and the seven control-surface slots, so every deploy resets them again. Treat
`deploy-prefs.sh` as a bootstrap action for a new or rebuilt machine.

## Files

- `bin/common.sh` — the Live-running guard and the prefs-directory resolution, shared so they
  cannot drift between capture and deploy. Sourced, not executable.
- `bin/discover.sh` -> `machines/<hostname>.md`, the committed report. Read-only, runs with
  Live open and on a machine with no Homebrew and no checkout (it prints to stdout by default).
- `bin/capture-prefs.sh` -> `prefs/`. Refuses while Live is running.
- `bin/deploy-prefs.sh` — `prefs/Preferences.cfg` -> `$LIVE_PREFS_DIR/Preferences.cfg`
  verbatim, and `prefs/Library.cfg.template` -> `$LIVE_PREFS_DIR/Library.cfg` rendered
  (`__HOME__` -> `$HOME`, the same `sed`-a-template shape `deploy.sh` uses). Backs every
  replaced file up to `<name>.bak.<timestamp>` first. Refuses while Live is running.
- `bin/bootstrap.sh` — Homebrew check, `brew bundle`, the syncthing service, the projects
  root, builds Hit, then prints the manual checklist.
- `Brewfile`, `plugins.md`, `syncthing.md` — see each.

`prefs/CAPTURE.txt` records the host, `$HOME`, prefs directory and macOS version a capture came
from. `deploy-prefs.sh` reads it back and warns when the homes differ, because `Library.cfg`
can be rewritten for another machine and `Preferences.cfg` — a binary blob with absolute paths
inside it — cannot.

## Never

- Never put `Preferences.cfg` or `Library.cfg` under Syncthing.
- Never let this checkout live inside a synced folder, or the rule above is silently defeated.
- Never sync `~/Library/Application Support/Splice*`. It is per-machine app state: a live
  LevelDB with a lock file, session cookies and a device certificate.
- Never sync `~/Music/Ableton/Factory Packs`. Large, licensed, re-downloadable. (Both machines
  have none today, so there is nothing to exclude yet — but the rule stands.)
- Never run Live on both machines against the same project. Syncthing is last-write-wins per
  file and a half-written `.als` from two directions is a truncated gzip stream that Live
  cannot open. Quit the set and wait for Syncthing to report idle before switching machines:

  ```bash
  curl -s -H "X-API-Key: $KEY" \
    'http://127.0.0.1:8384/rest/db/status?folder=ableton-projects' \
    | grep -o '"needFiles":[0-9]*'      # must be 0, and state must be "idle"
  ```

- Never click **Override Changes** on the machine with less content, or **Revert Local
  Changes** on the machine with more. Either one is total loss in the wrong direction.

## Verification

```bash
bun run ableton-env:discover            # on both machines, then diff the reports
```

- Save a preset in Live's User Library here -> appears in machine two's browser within ~30s.
- Open a synced set on machine two -> no missing samples, no disabled-plugin placeholders.
  The second one needs `bun run hit:build && bun run hit:install` there: `Hit` is built from
  `plugins/hit` in this repo, not installed from a cask.
- `bootstrap.sh` twice in a row -> the second run prints only `skip:` lines.
- `capture-prefs.sh` with Live open -> refuses, naming the pid.
- After a day of use, the conflict-copy counts in both reports are 0.

This subproject writes no log files, deliberately: the repo root's `.gitignore` has an
unanchored `*.log` that would swallow one. It would *not* catch Live's own 7.2 MB `Log.txt`,
which is why `capture-prefs.sh` copies a named allow-list of files rather than the directory.
