# Setting up machine two

Run these on **Benjamin's MacBook Pro (2)**, in order. It is the machine with the music on
it, so almost everything here is about getting its content out safely before anything is
shared. Constantine is nearly a fresh install and has nothing to contribute to the first
sync — it only receives.

Read §0 and §6 before you start. Steps 3 to 5 are irreversible in the ordinary sense (they
move files and spend time), and step 7 is the one that cannot be taken back if done in the
wrong order.

Nothing here is automated end to end on purpose. Pairing needs your consent on both
machines, and the first sync needs you to look at the result before flipping it live.

## 0. On Constantine first

The work is committed but not pushed, and this machine's checkout is stale — it predates
the `plugins/` move and has no `tools/` at all.

```bash
# on Constantine
git -C ~/projects/thegoldenmule/aibleton push
```

## 1. Update the checkout

```bash
cd ~/projects/thegoldenmule/aibleton
git pull
bun install
```

`bun install` will reshuffle `node_modules`: `hit/` moved to `plugins/hit/` since this
machine last pulled, so the workspace list changed.

If `bun` is not on this machine, every script below also runs directly:
`bash tools/ableton-env/bin/<name>.sh`.

## 2. Record what is here

```bash
LIVE_PREFS_DIR='Live 12.4.5' bun run ableton-env:discover --write
```

`LIVE_PREFS_DIR` is not optional here. This machine has three preferences directories —
`Live 12.4.5`, `Live 11.3.42` and `Live 11.3.43` — and the script refuses to guess, because
the highest version number is not necessarily the one you run. If you are not on 12.4.5,
use the directory you actually use and tell me, because Constantine is on 12.4.5 and
`Preferences.cfg` does not survive a version mismatch.

Commit the report and send it over; the diff against `machines/Constantine.md` is the
provisioning work.

```bash
git add tools/ableton-env/machines/ && git commit -m "ableton-env: report machine two"
```

## 3. Back this machine up

Time Machine, or a `cp -a` to an external disk. Do not skip this.

Syncthing is not a backup — it propagates every deletion faithfully and promptly. File
versioning only archives changes *arriving from the other machine*; it cannot undo a
mistake made locally. This backup is the only thing standing between a misclick in step 7
and losing the library.

## 4. Make every set self-contained

Open each set in `~/Desktop/Projects` and run **File > Collect All and Save**, then confirm
it reports nothing missing.

This is what makes "no missing samples on Constantine" true. Any set referencing a sample
outside the three synced folders — an old Downloads folder, a stray directory — will open
with warnings on the other machine otherwise. Doing it now also means the rewrite churn
happens locally at disk speed rather than over the wire while Syncthing is hashing.

Quit Live afterwards and leave it quit until step 8.

## 5. Move the projects into one root

```bash
mkdir -p ~/Music/Ableton/Projects
mv ~/Desktop/Projects/* ~/Music/Ableton/Projects/
mv ~/Desktop/"live-2 Project" ~/Music/Ableton/Projects/
rmdir ~/Desktop/Projects
```

That is `kbw-material`, `kbw-drums`, `psd`, `whenthefunkhits Project`, and the stray
`live-2 Project` that was sitting loose on the Desktop.

Why move at all: `~/Desktop` is a bad Syncthing root. Finder rewrites `.DS_Store` there
constantly, and macOS can enroll Desktop into iCloud Drive later — two sync engines over
one tree is the scenario Ableton documents as a cause of corrupt sets. `~/Music/Ableton`
is never iCloud-managed, and it puts the projects beside the User Library.

Then record the manifest that proves the sync worked, later:

```bash
for r in ~/Music/Ableton/"User Library" ~/Music/Ableton/Projects ~/Splice; do
  find "$r" -type f -print0 | sort -z | xargs -0 shasum -a 256 > ~/"$(basename "$r").manifest"
done
```

## 6. Provision

```bash
bun run ableton-env:bootstrap
```

Installs Syncthing (the formula, started under `brew services`), `cmake`/`ninja`, adopts
the existing `Splice.app` into Homebrew, creates the projects root, builds and installs the
Hit plugin, then prints the pairing steps and the plugin checklist.

It is idempotent — run it twice if you want to see it skip everything. It will **not**
install Homebrew (that needs a sudo password; it prints the command instead) and it will
**not** pair devices.

Building Hit matters: `Hit.vst3` is not installed on this machine, and it is built from
`plugins/hit` in this repo rather than downloaded. Without it, any synced set using Hit
opens with a disabled-plugin placeholder.

## 7. The staged first sync

**This is the step that can destroy this machine's library. Read it through first.**

Constantine is *nearly* empty, not empty — its User Library skeleton is dated 2026-09-03.
Syncthing resolves a same-path conflict by newest modification time, so its blank
fresh-install defaults would win against your customised files. That is why the transfer is
staged one-directional rather than symmetric.

Full detail and the ignore patterns are in `tools/ableton-env/syncthing.md`. The shape:

1. **Here**, add the three folders as **Send Only**, with these exact ids, and let them
   scan. Do not share yet.

   | id | path |
   |---|---|
   | `ableton-userlib` | `~/Music/Ableton/User Library` |
   | `ableton-projects` | `~/Music/Ableton/Projects` |
   | `splice-content` | `~/Splice` |

2. **On Constantine**, the same three ids as **Receive Only**, pointing at emptied paths.
3. Exchange device ids and pair. Constantine's is
   `YRYJN4V-5WWRZXH-UKU46EF-2VST7NS-JQNU57V-EKAVAUU-K6RVJLF-SJGZZQD`; its UI is on
   `http://127.0.0.1:8384`.
4. Share each folder from **here** to Constantine; accept there.
5. Set the ignore patterns from `syncthing.md` **identically on both machines** — Syncthing
   never syncs `.stignore` itself, and divergent ignores produce a permanent out-of-sync
   state.
6. Wait. Verify by evidence, not the percentage: Global State == Local State and Out of
   Sync Items == 0 on both, then regenerate the manifest on Constantine and diff it against
   the one from step 5.
7. **Flip Constantine to Send & Receive first, then this machine. This machine last,
   always.**

While staged, Send Only here means nothing Constantine does can touch this machine, and
Receive Only there means it announces nothing. Two independent guarantees.

**Do not click Override Changes** (here — it enforces this machine's state on the cluster)
**or Revert Local Changes** (on Constantine). Either is total loss in the wrong direction.

## 8. Hand the preferences over

With Live quit:

```bash
LIVE_PREFS_DIR='Live 12.4.5' bun run ableton-env:capture-prefs
git add tools/ableton-env/prefs && git commit -m "ableton-env: seed preferences captured on machine two"
git push
```

It refuses while Live is running, deliberately: Live rewrites `Preferences.cfg` and
`Library.cfg` whenever a setting changes and again on quit, so anything captured mid-session
is discarded the moment you close it.

Constantine then runs `bun run ableton-env:deploy-prefs`, which backs up what it replaces
and sets key mappings, warp defaults, theme, browser favourites, labels and Places. Audio
device, sample rate, buffer size, MIDI ports and the control-surface slots do not carry —
they are bound to each machine's hardware and get set once, by hand, there.

## Afterwards

- Never run Live on both machines against the same project. Syncthing is last-write-wins
  per file, and a half-written `.als` from two directions is a truncated gzip stream Live
  cannot open. Quit the set and let Syncthing go idle before switching machines.
- A day later, run `bun run ableton-env:discover` on both. The conflict-copy counts must be
  zero.
- Expect a long browser re-index on Constantine the first time the User Library lands —
  that is Live's separate `Ableton Index` helper, and it is normal.
