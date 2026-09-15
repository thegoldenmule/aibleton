# Hit

An audio trigger for Ableton Live. Put it on a drum track and every hit plays a bass note: a one-shot sample, a built-in synth, or the next note of a sequence you write. It also sends the note out as MIDI (VST3), so it can drive any instrument on another track.

It is a JUCE 9 plugin (VST3, AU and a Standalone app, macOS Apple Silicon) with a WebView editor written in TypeScript. Company **Golden Mule**, product **Hit**.

## Install

Requirements: Xcode Command Line Tools, CMake and Ninja (`brew install cmake ninja`), and [Bun](https://bun.sh) for the editor page. Run from the repo root:

```bash
bun install
bun run hit:install              # Release build, installs the VST3 and AU into ~/Library/Audio/Plug-Ins
bun run hit:install -- --validate  # ...and run pluginval + auval afterwards (brew install --cask pluginval)
```

Then in Live: quit and relaunch it (Live never reloads a rebuilt plugin), open Settings › Plug-Ins, enable **Audio Units** and **Use VST3 Plug-In System Folder**, and press **Rescan**. Hit is listed under *Golden Mule*.

## Use

1. Drop **Hit** (the VST3) on a drum track.
2. Pick the drum in the preset menu: Kick, Snare, Rack tom, Floor tom, Hi-hat, Ride, Crash, or Kit for a whole-kit mic. A preset sets the detector; your sound and notes stay as they are unless **also load sound** is on.
3. Play. The LED flashes per hit and the bass plays on top of the drum. Turn **Dry** down to hear the bass alone.
4. If hits are missed or doubled, press **Learn**, play the drum for eight seconds, and the thresholds are set from what it heard. Fine-tune with the knobs (below).
5. To play an instrument on another track instead: on a MIDI track set *MIDI From* to the drum track and the channel to *Hit*. MIDI out is VST3 only; Live does not take MIDI from AU effects, and the AU build says so in its footer.

### The sections

- **Input.** *Band low / high* is the frequency band the detector listens to; it decides whether a hit is this drum. The meter shows the raw input (top) and the band's envelope (bottom) with a tick at the open threshold.
- **Detector.** *Open* fires a hit when the band envelope crosses it upward; *Close* (lower) is where the gate re-arms. *Hold* keeps the gate open at least this long, *Retrigger* blocks a second hit sooner than this, and *Re-arm* is how sharp a rise counts as a new stroke while the drum is still ringing (rolls). *Bleed guard* refuses a hit far quieter than the ones just played, which is what a neighbouring drum leaking into the mic looks like. Velocity is measured on the raw input over *Window* ms and mapped through *Curve* between *Min* and *Max*. *Look-ahead* delays the dry signal so the note can land on the transient; it is reported to Live as latency.
- **Sound.** *Sample*: a one-shot WAV/AIFF/FLAC, played as C2 and transposed by the note. *Synth*: sine, triangle or saw with a filter, a pitch drop at the start, and ADSR. *MIDI only*: nothing plays here. *Pitch*, *Level* and *Dry* apply to whichever is chosen.
- **Notes.** *Root* plus a list of semitone offsets, one per hit: `0 0 7 12` plays root, root, fifth, octave. *Walk* is up, down, random or as written; *Idle reset* restarts the walk after a pause.
- **MIDI.** On/off, channel, how notes end (fixed length, on the next hit, or when the gate closes), the length, and an optional fixed note instead of the sequence.

### Presets

The eight drum presets are detector presets; they live in `presets/factory/`. **Save as…** writes your whole state (detector, sound, notes, sample path) to `~/Library/Audio/Presets/Golden Mule/Hit/<name>.hitpreset`, listed under *Yours*. The dot next to the menu lights when something changed since the load.

## Develop

```bash
bun run hit:configure && bun run hit:build   # Debug build; also installs the bundles
bun run hit:test                             # Catch2 through CTest: hit_tests (JUCE-free dsp) + hit_juce_tests
bun run hit:validate                         # pluginval strictness 5 on both formats + auval
bun run hit:ui                               # the editor page alone in a browser with mock state, on :5173
```

Layout:

```
plugins/hit/
  CMakeLists.txt        JUCE 9.0.2 and Catch2 via FetchContent; targets Hit, hit_tests, hit_juce_tests
  install.sh            Release build + install (bun run hit:install)
  presets/factory/      the eight drum presets, embedded into the plugin
  src/dsp/              detector, envelope, filters, velocity map, stepper: header-only, no JUCE, deterministic
  src/engine/           synth voice, sample player, the engine that renders notes at their sample offset
  src/midi/             note scheduler (note-off strategies)
  src/state/            parameter layout, state tree, presets
  src/PluginProcessor.* the audio thread; src/PluginEditor.* + WebBridge.* the WebView editor
  tests/                Catch2; fixtures.h makes synthetic kicks, snares and bleed
  ui/                   the editor page: Vite + React + Tailwind, embedded into the plugin at build time
```

The detector lives in `src/dsp` and never sees JUCE, so its tests build in seconds and run on synthetic drums. The audio thread never allocates, locks or touches files. Live loads a rebuilt plugin only after a restart; after AU rebuilds also run `killall -9 AudioComponentRegistrar`. To hot-reload the page inside the plugin, configure with `-DHIT_DEV_SERVER=ON` (Debug) and run `bun run hit:ui`.

Things not in this version: a root-note field for samples (they play as C2), the reject band's controls (it exists in the detector, off by default), and a sidechain input to trigger from another track.
