# Plug-ins

Not automation. This exists so that a reinstall does not require remembering what was here.
Regenerate the live inventory with `bin/discover.sh`.

## Installed, and how

| Vendor | Product | How | Notes |
|---|---|---|---|
| Ableton | Live 12 **Standard** | ableton.com download + licence | Standard, not Suite. Not in the Brewfile: authorisation is manual either way. |
| Golden Mule | Hit (VST3 + AU) | `bun run hit:configure && bun run hit:build && bun run hit:install` | This repo, `plugins/hit`. Installs into `~/Library/Audio/Plug-Ins/`. **Build it on both machines** or synced sets that use it show a placeholder. |
| Splice | Splice Sounds, Splice INSTRUMENT, SpliceBridge, Sounds Listener | installed by the Splice app (`cask "splice"`) | System-wide under `/Library/Audio/Plug-Ins/`. Nothing to do beyond logging in. |

As of 2026-09-15 that is the entire inventory on both machines. Both VST2 directories are
empty; machine two has no user-level plug-ins at all yet.

## Not installed — cask names verified 2026-09-15

All five resolve today. None is in the Brewfile, because each manages plug-ins that neither
machine owns, and two of them run a `.pkg` needing a sudo password, which would destroy
`bootstrap.sh`'s non-interactive property and its "run it twice" guarantee. Add the line to the
Brewfile only when a machine actually owns something the manager manages.

| Vendor | Manager | Cask | Version | Caveat |
|---|---|---|---|---|
| Native Instruments | Native Access | `native-access` | 3.25.2 | drag-install |
| Waves | Waves Central | `waves-central` | 17.0.4 | drag-install |
| Arturia | Software Center | `arturia-software-center` | 2.12.0.3157 | runs a `.pkg`; needs sudo |
| iZotope | Product Portal | `izotope-product-portal` | 1.4.9 | installer cask; needs sudo |
| Splice | — | `splice` | 5.4.12 | **in the Brewfile** |

## Packs

Both machines have an empty `~/Music/Ableton/Factory Packs`, so there is no Pack delta to
provision and nothing to go missing. Packs are excluded from sync by design — large, licensed,
re-downloadable from the ableton.com account — and that stays true if either machine installs
some later. Get the inventory from Live's **Preferences > Library > Installed Packs**, not from
`AddOns.txt`, which despite the name is a log.

## Options.txt

Neither machine has one; Live only creates it if you write it by hand. Two entries worth
knowing about if the situation calls for them:

- `-IndexerPriority=Idle` — throttles the browser re-index that a freshly synced User Library
  triggers. Values run Idle through Normal.

A malformed entry produces an error dialog at launch, so add one deliberately or not at all.
