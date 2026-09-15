#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

#include <array>

#include "dsp/Detector.h"
#include "dsp/Stepper.h"
#include "dsp/VelocityMap.h"

namespace hit::param {

// Every parameter id, in one place. hit/ui/src/bridge/ids.ts mirrors this list
// and a test keeps the two identical.
namespace id {
constexpr const char* detLowHz = "det.lowHz";
constexpr const char* detHighHz = "det.highHz";
constexpr const char* detOpen = "det.open";
constexpr const char* detClose = "det.close";
constexpr const char* detAttack = "det.attack";
constexpr const char* detRelease = "det.release";
constexpr const char* detHold = "det.hold";
constexpr const char* detRetrig = "det.retrig";
constexpr const char* detRearm = "det.rearm";
constexpr const char* detVelWin = "det.velWin";
constexpr const char* detBleed = "det.bleed";
constexpr const char* detRejectOn = "det.rejectOn";
constexpr const char* detRejectLow = "det.rejectLow";
constexpr const char* detRejectHigh = "det.rejectHigh";
constexpr const char* detRejectRatio = "det.rejectRatio";
constexpr const char* detLookahead = "det.lookahead";
constexpr const char* velCurve = "vel.curve";
constexpr const char* velMin = "vel.min";
constexpr const char* velMax = "vel.max";
constexpr const char* stepRoot = "step.root";
constexpr const char* stepMode = "step.mode";
constexpr const char* stepIdleReset = "step.idleReset";
constexpr const char* engMode = "eng.mode";
constexpr const char* engLevel = "eng.level";
constexpr const char* engMix = "eng.mix";
constexpr const char* engPitch = "eng.pitch";
constexpr const char* engWave = "eng.wave";
constexpr const char* engLpf = "eng.lpf";
constexpr const char* engDrop = "eng.drop";
constexpr const char* engA = "eng.a";
constexpr const char* engD = "eng.d";
constexpr const char* engS = "eng.s";
constexpr const char* engR = "eng.r";
constexpr const char* midiOn = "midi.on";
constexpr const char* midiCh = "midi.ch";
constexpr const char* midiNoteOff = "midi.noteOff";
constexpr const char* midiLen = "midi.len";
constexpr const char* midiFixedNote = "midi.fixedNote";
} // namespace id

constexpr std::array<const char*, 38> kAllIds = {
    id::detLowHz, id::detHighHz, id::detOpen, id::detClose, id::detAttack, id::detRelease, id::detHold, id::detRetrig,
    id::detRearm, id::detVelWin, id::detBleed, id::detRejectOn, id::detRejectLow, id::detRejectHigh, id::detRejectRatio,
    id::detLookahead, id::velCurve, id::velMin, id::velMax, id::stepRoot, id::stepMode, id::stepIdleReset, id::engMode,
    id::engLevel, id::engMix, id::engPitch, id::engWave, id::engLpf, id::engDrop, id::engA, id::engD, id::engS, id::engR,
    id::midiOn, id::midiCh, id::midiNoteOff, id::midiLen, id::midiFixedNote};

// The ids a drum preset owns: the detector and the velocity map, nothing about the sound.
constexpr std::array<const char*, 19> kDetectorIds = {
    id::detLowHz, id::detHighHz, id::detOpen, id::detClose, id::detAttack, id::detRelease, id::detHold, id::detRetrig,
    id::detRearm, id::detVelWin, id::detBleed, id::detRejectOn, id::detRejectLow, id::detRejectHigh, id::detRejectRatio,
    id::detLookahead, id::velCurve, id::velMin, id::velMax};

enum class EngineMode { Sample = 0, Synth, MidiOnly };
enum class Wave { Sine = 0, Triangle, Saw };
enum class NoteOff { Fixed = 0, UntilNext, GateClose };

inline const juce::StringArray kVelCurveNames{"Linear", "Soft", "Hard", "Fixed"};
inline const juce::StringArray kStepModeNames{"Up", "Down", "Random", "As written"};
inline const juce::StringArray kEngineModeNames{"Sample", "Synth", "MIDI only"};
inline const juce::StringArray kWaveNames{"Sine", "Triangle", "Saw"};
inline const juce::StringArray kNoteOffNames{"Fixed length", "Until next hit", "On gate close"};

inline juce::NormalisableRange<float> logRange(float lo, float hi) {
  return {lo, hi, [lo, hi](float, float, float v) { return lo * std::pow(hi / lo, v); },
          [lo, hi](float, float, float v) { return std::log(v / lo) / std::log(hi / lo); }};
}

inline juce::NormalisableRange<float> logRangeWithZero(float hi, float knee) {
  // 0 at the bottom, then log from `knee` to `hi`: for times that may be off.
  return {0.0f, hi,
          [hi, knee](float, float, float v) { return v <= 0.0f ? 0.0f : knee * std::pow(hi / knee, v); },
          [hi, knee](float, float, float v) { return v <= 0.0f ? 0.0f : std::log(std::max(v, knee) / knee) / std::log(hi / knee); }};
}

inline juce::AudioProcessorValueTreeState::ParameterLayout createLayout() {
  using namespace juce;
  using P = ParameterID;
  auto f = [](const char* pid, const String& name, NormalisableRange<float> range, float def, const String& label,
              bool automatable = true) {
    return std::make_unique<AudioParameterFloat>(P{pid, 1}, name, range, def,
                                                 AudioParameterFloatAttributes().withLabel(label).withAutomatable(automatable));
  };
  auto i = [](const char* pid, const String& name, int lo, int hi, int def) {
    return std::make_unique<AudioParameterInt>(P{pid, 1}, name, lo, hi, def);
  };
  auto c = [](const char* pid, const String& name, const StringArray& choices, int def) {
    return std::make_unique<AudioParameterChoice>(P{pid, 1}, name, choices, def);
  };
  auto b = [](const char* pid, const String& name, bool def) {
    return std::make_unique<AudioParameterBool>(P{pid, 1}, name, def);
  };

  AudioProcessorValueTreeState::ParameterLayout layout;
  layout.add(
      f(id::detLowHz, "Band Low", logRange(20.0f, 10000.0f), 40.0f, "Hz"),
      f(id::detHighHz, "Band High", logRange(60.0f, 20000.0f), 160.0f, "Hz"),
      f(id::detOpen, "Open", {-60.0f, 0.0f, 0.1f}, -20.0f, "dB"),
      f(id::detClose, "Close", {-70.0f, 0.0f, 0.1f}, -32.0f, "dB"),
      f(id::detAttack, "Attack", logRange(0.1f, 10.0f), 0.5f, "ms"),
      f(id::detRelease, "Release", logRange(5.0f, 500.0f), 40.0f, "ms"),
      f(id::detHold, "Hold", logRangeWithZero(300.0f, 1.0f), 40.0f, "ms"),
      f(id::detRetrig, "Retrigger", logRange(5.0f, 500.0f), 50.0f, "ms"),
      f(id::detRearm, "Re-arm Rise", {0.0f, 24.0f, 0.1f}, 4.0f, "dB"),
      f(id::detVelWin, "Vel Window", {0.0f, 10.0f, 0.1f}, 4.0f, "ms"),
      f(id::detBleed, "Bleed Guard", {0.0f, 1.0f, 0.01f}, 0.3f, ""),
      b(id::detRejectOn, "Reject Band", false),
      f(id::detRejectLow, "Reject Low", logRange(20.0f, 20000.0f), 2000.0f, "Hz"),
      f(id::detRejectHigh, "Reject High", logRange(20.0f, 20000.0f), 5000.0f, "Hz"),
      f(id::detRejectRatio, "Reject Ratio", {1.0f, 30.0f, 0.1f}, 8.0f, "x"),
      f(id::detLookahead, "Look-ahead", {0.0f, 10.0f, 0.1f}, 0.0f, "ms", false),
      c(id::velCurve, "Velocity Curve", kVelCurveNames, 1),
      i(id::velMin, "Velocity Min", 1, 127, 30),
      i(id::velMax, "Velocity Max", 1, 127, 127),
      i(id::stepRoot, "Root", 24, 72, 36),
      c(id::stepMode, "Step Mode", kStepModeNames, 0),
      f(id::stepIdleReset, "Idle Reset", logRangeWithZero(10000.0f, 100.0f), 2000.0f, "ms"),
      c(id::engMode, "Engine", kEngineModeNames, 1),
      f(id::engLevel, "Level", {-60.0f, 6.0f, 0.1f}, 0.0f, "dB"),
      f(id::engMix, "Dry", {0.0f, 100.0f, 1.0f}, 100.0f, "%"),
      f(id::engPitch, "Pitch", {-24.0f, 24.0f, 1.0f}, 0.0f, "st"),
      c(id::engWave, "Wave", kWaveNames, 0),
      f(id::engLpf, "Filter", logRange(50.0f, 20000.0f), 800.0f, "Hz"),
      f(id::engDrop, "Pitch Drop", {0.0f, 24.0f, 0.5f}, 12.0f, "st"),
      f(id::engA, "Attack", logRangeWithZero(2000.0f, 0.5f), 1.0f, "ms"),
      f(id::engD, "Decay", logRange(1.0f, 2000.0f), 300.0f, "ms"),
      f(id::engS, "Sustain", {0.0f, 1.0f, 0.01f}, 0.0f, ""),
      f(id::engR, "Release", logRange(1.0f, 2000.0f), 80.0f, "ms"),
      b(id::midiOn, "MIDI Out", true),
      i(id::midiCh, "MIDI Channel", 1, 16, 1),
      c(id::midiNoteOff, "Note-off", kNoteOffNames, 0),
      f(id::midiLen, "Note Length", logRange(10.0f, 2000.0f), 120.0f, "ms"),
      i(id::midiFixedNote, "Fixed Note", -1, 127, -1));
  return layout;
}

// Raw atomic handles for the audio thread: read once per block, never looked up by string there.
struct Refs {
  explicit Refs(juce::AudioProcessorValueTreeState& s) {
    for (size_t k = 0; k < kAllIds.size(); ++k) {
      values[k] = s.getRawParameterValue(kAllIds[k]);
      jassert(values[k] != nullptr);
    }
  }
  float get(const char* pid) const {
    for (size_t k = 0; k < kAllIds.size(); ++k)
      if (kAllIds[k] == pid) return values[k]->load();  // pointer identity: ids are the constants above
    jassertfalse;
    return 0.0f;
  }
  std::array<std::atomic<float>*, kAllIds.size()> values{};
};

inline hit::dsp::DetectorParams detectorParams(const Refs& r) {
  hit::dsp::DetectorParams p;
  p.lowHz = r.get(id::detLowHz);
  p.highHz = r.get(id::detHighHz);
  p.openDb = r.get(id::detOpen);
  p.closeDb = r.get(id::detClose);
  p.attackMs = r.get(id::detAttack);
  p.releaseMs = r.get(id::detRelease);
  p.holdMs = r.get(id::detHold);
  p.retriggerMs = r.get(id::detRetrig);
  p.rearmDb = r.get(id::detRearm);
  p.velocityWindowMs = r.get(id::detVelWin);
  p.bleedGuard = r.get(id::detBleed);
  p.rejectEnabled = r.get(id::detRejectOn) > 0.5f;
  p.rejectLowHz = r.get(id::detRejectLow);
  p.rejectHighHz = r.get(id::detRejectHigh);
  p.rejectRatio = r.get(id::detRejectRatio);
  return p;
}

inline bool operator==(const hit::dsp::DetectorParams& a, const hit::dsp::DetectorParams& b) {
  using juce::exactlyEqual;
  return exactlyEqual(a.lowHz, b.lowHz) && exactlyEqual(a.highHz, b.highHz) && exactlyEqual(a.openDb, b.openDb) &&
         exactlyEqual(a.closeDb, b.closeDb) && exactlyEqual(a.attackMs, b.attackMs) && exactlyEqual(a.releaseMs, b.releaseMs) &&
         exactlyEqual(a.holdMs, b.holdMs) && exactlyEqual(a.retriggerMs, b.retriggerMs) && exactlyEqual(a.rearmDb, b.rearmDb) &&
         exactlyEqual(a.riseWindowMs, b.riseWindowMs) && exactlyEqual(a.smoothMs, b.smoothMs) &&
         exactlyEqual(a.velocityWindowMs, b.velocityWindowMs) && exactlyEqual(a.bleedGuard, b.bleedGuard) &&
         exactlyEqual(a.recentPeakDecayMs, b.recentPeakDecayMs) && a.rejectEnabled == b.rejectEnabled &&
         exactlyEqual(a.rejectLowHz, b.rejectLowHz) && exactlyEqual(a.rejectHighHz, b.rejectHighHz) &&
         exactlyEqual(a.rejectRatio, b.rejectRatio) && a.bandStages == b.bandStages;
}
inline bool operator!=(const hit::dsp::DetectorParams& a, const hit::dsp::DetectorParams& b) { return !(a == b); }

} // namespace hit::param
