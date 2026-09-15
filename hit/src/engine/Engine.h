#pragma once

#include <juce_audio_basics/juce_audio_basics.h>

#include "engine/SamplePlayer.h"
#include "engine/SynthVoice.h"
#include "midi/NoteScheduler.h"
#include "state/Parameters.h"

namespace hit::engine {

// Plays the notes the scheduler decided, at their sample offsets: a synth,
// a one-shot sampler, or nothing (MIDI only). Owns no state that outlives a
// block except the voices.
class Engine {
public:
  static constexpr int kSynthVoices = 8;

  Engine() {
    for (int i = 0; i < kSynthVoices; ++i) synth.addVoice(new SynthVoice(synthParams));
    synth.addSound(new SynthSound());
    synth.setMinimumRenderingSubdivisionSize(1, true);  // sample-accurate onsets
  }

  void prepare(double fs, int maxBlock) {
    synth.setCurrentPlaybackSampleRate(fs);
    player.prepare(fs);
    scratch.setSize(2, maxBlock, false, false, true);
    midi.ensureSize(1024);
  }

  void setMode(hit::param::EngineMode m) { mode = m; }
  SynthParams& synthParameters() { return synthParams; }
  SamplePlayer& sampler() { return player; }

  void reset() {
    synth.allNotesOff(0, false);
    player.stopAll();
  }

  // Adds the engine's output for this block into `out`, scaled by `gain`.
  void render(juce::AudioBuffer<float>& out, const hit::midi::EventList& events, int n, float gain) {
    if (mode == hit::param::EngineMode::MidiOnly) return;
    const int channels = out.getNumChannels();
    scratch.clear(0, n);
    juce::AudioBuffer<float> block(scratch.getArrayOfWritePointers(), juce::jmin(channels, scratch.getNumChannels()), n);

    if (mode == hit::param::EngineMode::Synth) {
      midi.clear();
      for (const auto& e : events)
        midi.addEvent(e.on ? juce::MidiMessage::noteOn(1, e.note, static_cast<juce::uint8>(e.velocity))
                           : juce::MidiMessage::noteOff(1, e.note), e.offset);
      synth.renderNextBlock(block, midi, 0, n);
    } else {
      int cursor = 0;
      for (const auto& e : events) {
        if (e.offset > cursor) { player.render(block, cursor, e.offset - cursor); cursor = e.offset; }
        if (e.on) player.noteOn(e.note, static_cast<float>(e.velocity) / 127.0f);
        else player.noteOff(e.note);
      }
      if (n > cursor) player.render(block, cursor, n - cursor);
    }

    for (int ch = 0; ch < channels; ++ch) out.addFrom(ch, 0, block, juce::jmin(ch, block.getNumChannels() - 1), 0, n, gain);
  }

private:
  hit::param::EngineMode mode = hit::param::EngineMode::Synth;
  SynthParams synthParams;
  juce::Synthesiser synth;
  SamplePlayer player;
  juce::AudioBuffer<float> scratch;
  juce::MidiBuffer midi;
};

} // namespace hit::engine
