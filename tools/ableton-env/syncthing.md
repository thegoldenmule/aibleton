# Syncthing

Three folders, explicit ids so the two configs are comparable by eye. Syncthing generates
random ones; type these instead.

| id | path | type | versioning |
|---|---|---|---|
| `ableton-userlib` | `~/Music/Ableton/User Library` | Send & Receive | Simple, keep 5 |
| `ableton-projects` | `~/Music/Ableton/Projects` | Send & Receive | Staggered, 180 days |
| `splice-content` | `~/Splice` | Send & Receive | none |

**Never add `~/Music/Ableton` itself.** The first two folders are siblings under it precisely
so `Factory Packs` and `Live Recordings` stay out without needing an ignore rule.

On `ableton-projects` also set:

- **`fsWatcherDelayS = 60`** (default 10). Live writes an `.als` as gzipped XML; a partial
  read is a truncated gzip stream Live cannot open. Accumulating changes for a minute
  substantially narrows the window in which Syncthing hashes a half-written save.
- **`versioning.fsPath` outside the folder**, e.g. `~/.ableton-stversions/projects`, on the
  same filesystem or the move fails. Staggered versioning's default store is `.stversions`
  *inside* the folder, which Live's browser indexer walks and surfaces as phantom sets.

`splice-content` gets no versioning: the content is immutable, licensed and re-downloadable
from the account, so versioning would pay storage forever to protect files Splice already has.

## Pairing

This needs you on both machines — device ids have to be ferried across and consent given at
each end. There is no way to do it from one side.

1. Open the Syncthing UI on both machines (`http://127.0.0.1:8384`). Set a GUI username and
   password on each.
2. On machine two, **Actions > Show ID**. (`bootstrap.sh` prints it too.)
3. On machine one, **Add Remote Device**, paste the id.
4. Accept the pairing prompt on machine two.
5. Confirm `syncthing --version` matches on both **before** sharing anything.

## Ignore patterns

`.stignore` is **never synced between devices**. Set these by hand on both machines, or place
a `.stignore-shared` on each and reference it with `#include .stignore-shared` — note that an
absent include file is an error, so it has to exist before it is referenced. Divergent ignores
produce a permanent out-of-sync state.

Shared preamble, all three folders:

```
(?d).DS_Store
(?d)._*
(?d).Spotlight-V100
(?d).fseventsd
(?d).TemporaryItems
(?d).Trashes
(?d).AppleDouble
(?d)Icon?
```

`Icon?` matches the file whose literal name is `Icon\r` — present in the User Library and in
every Ableton project folder. Its payload lives in a resource fork, and Syncthing does not sync
extended attributes by default, so it arrives on the other machine as a 0-byte file with a
carriage return in the name: pure noise. `(?d)` marks all of these deletable, so none of them
can block a directory removal.

`ableton-projects` adds:

```
(?d)Backup
```

Live's per-project autosave directory. High write volume, no value on the second machine.
`(?d)` so that deleting a project on one machine can actually remove the folder on the other;
the trade-off is that machine's local autosaves for the deleted project go with it.

`splice-content` adds:

```
*.part
*.download
*.crdownload
/.splice
```

`.splice` is the Splice app's folder marker and contains the account id. Each machine writes
its own when you point its Content Folder at the synced path; importing a foreign one risks the
app's "folder is inside another Splice folder" error.

### Never ignored, deliberately

- **`*.sync-conflict-*`** — conflict resolution happens in the puller *before* the ignore rule
  applies, so the losing copy is still written to disk, just hidden from the index and never
  propagated. That converts a visible, recoverable conflict into silent one-sided data loss.
  `discover.sh` counts them instead. (And `(*)` — which the source plan recommends for this —
  does nothing at all: Syncthing's only parenthesised constructs are the `(?i)` and `(?d)`
  prefixes, so `(*)` is a literal glob matching a name wrapped in parentheses, like `(draft)`.)
- **`*.asd`** — not "regenerated automatically, rewritten constantly". An `.asd` is written
  once when a sample is first analysed and thereafter only when you press Save in Clip View —
  and what that stores is warp mode, warp markers, loop region and gain. Those are decisions,
  not cache. A few KB each.
- **`Ableton Project Info`, `Ableton Folder Info`** — what make a directory a Project root or a
  Library root to Live.
- **`Samples/`** inside a project, `Samples/Processed/` included. It looks like a cache but
  holds consolidated and cropped clips the set references by path; ignoring it produces exactly
  the missing-sample warnings you are trying to avoid.

## The first sync is staged, not symmetric

A folder added fresh has an empty index, and a deletion is an *event* rather than a state — it
can only be announced for a file the index previously recorded. So a clean first connect
between an empty folder and a full one **unions**, and the naive fear is unfounded.

But Constantine is *nearly* empty, not empty. Its User Library skeleton is dated 2026-09-03,
and conflict resolution is newest-mtime-wins, so a blank fresh-install default here can
overwrite a customised file of the same path on machine two. That is real, and it is what the
staging removes. Steps E and F then add two independent guarantees on top.

**A. Freeze.** Quit Live and the Splice app on both machines; `pgrep -x Live` must be silent.
Take a real backup of machine two's three roots — Syncthing is not a backup, it propagates
every deletion faithfully. Run **Collect All and Save** on every set on machine two and confirm
no missing files: that is what makes "no missing-sample warnings on machine two" true, and
doing it now means the churn happens at disk speed rather than mid-sync. Then record a manifest:

```bash
find "$ROOT" -type f -print0 | sort -z | xargs -0 shasum -a 256 > manifest.txt
```

**B. Move projects.** On machine two, `~/Desktop/Projects/*` and the stray
`~/Desktop/live-2 Project` into `~/Music/Ableton/Projects/`. Desktop is a bad sync root:
Finder rewrites `.DS_Store` there constantly, and macOS can enroll Desktop into iCloud Drive
later — two sync engines over one tree is Ableton's documented set-corruption scenario.

**C. Install.** `bun run ableton-env:bootstrap` on both. Matched versions, confirmed.

**D. Empty machine one's targets.** Move aside rather than merge, and keep the copies until G:

```bash
mv ~/Music/Ableton/"User Library" ~/Music/Ableton/"User Library.preexisting-$(date +%Y%m%d)"
mkdir ~/Music/Ableton/"User Library"
mv ~/Splice ~/Splice.preexisting-$(date +%Y%m%d) && mkdir ~/Splice
```

With zero files present, no same-path conflict is possible.

**E. Stage.** On machine two, add the three folders as **Send Only** and let them scan. On
machine one, add the same folder **ids** as **Receive Only**, pointing at the now-empty paths.
Pair, share each folder from machine two, accept on machine one. In this window machine two
ignores all incoming changes and machine one announces nothing, so neither can hurt the other.

Do not touch **Override Changes** on machine two (it enforces its state on the cluster) or
**Revert Local Changes** on machine one. Either is total loss in the wrong direction.

**F. Verify by evidence**, not by the percentage. Global State == Local State and Out of Sync
Items == 0 on both, then regenerate the manifest on machine one and `diff` it against machine
two's, modulo ignored paths.

**G. Flip.** Machine one to Send & Receive first, then machine two. **Machine two last,
always.** Re-verify, then inspect and delete the `.preexisting-*` directories.

## Other things worth knowing

- Syncthing 2.x migrated its database from LevelDB to SQLite on first launch and there is no
  documented downgrade. Treat the upgrade as one-way.
- Deletions are forgotten after six months. A machine offline longer than that resurrects files
  deleted in the interim.
- Install the **formula**, not the cask: `brew info --cask syncthing` redirects to the renamed
  `syncthing-app`, which bundles its own daemon and would fight `brew services`. Running both
  corrupts the shared config and database.
- **Never sync `~/Library/Application Support/Splice*`.** Per-machine app state: an Electron
  profile with a live LevelDB lock, session cookies and a device certificate.
- Live 12's own in-browser Splice integration downloads into the **User Library**
  (`SpliceDownloadFolderModeMember` in `Library.cfg`), which is a different sink from the
  desktop app's `~/Splice`. The two folders do not overlap; keep them straight when diagnosing.
- A newly-arrived User Library triggers a full browser re-index by Live's separate
  `Ableton Index` helper. Expect sustained CPU on first sync and an incomplete-looking browser
  until it finishes. `-IndexerPriority=Idle` in `Options.txt` tames it if it becomes intrusive.
