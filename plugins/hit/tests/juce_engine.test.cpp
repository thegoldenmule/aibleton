#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <vector>

#include "PluginProcessor.h"
#include "engine/Engine.h"
#include "fixtures.h"
#include "midi/NoteScheduler.h"
#include "state/Parameters.h"
#include "state/StateTree.h"

namespace {
float energy(const juce::AudioBuffer<float>& b, int from, int to) {
  float e = 0.0f;
  for (int i = from; i < to; ++i) e += b.getSample(0, i) * b.getSample(0, i);
  return e;
}
} // namespace

TEST_CASE("the synth engine starts a note exactly at its offset", "[engine]") {
  hit::engine::Engine engine;
  engine.prepare(48000.0, 512);
  engine.setMode(hit::param::EngineMode::Synth);
  hit::midi::EventList events;
  events.add({100, true, 36, 100});
  juce::AudioBuffer<float> out(2, 512);
  out.clear();
  engine.render(out, events, 512, 1.0f);
  CHECK(energy(out, 0, 100) == 0.0f);
  CHECK(energy(out, 100, 512) > 0.0f);
}

TEST_CASE("the sampler plays a loaded sample and steals voices without allocating", "[engine]") {
  hit::engine::SamplePlayer player;
  player.prepare(48000.0);
  hit::engine::SampleData data;
  data.buffer.setSize(1, 1000);
  for (int i = 0; i < 1000; ++i) data.buffer.setSample(0, i, 1.0f);
  data.sourceSampleRate = 48000.0;
  player.setSample(&data);
  for (int i = 0; i < hit::engine::SamplePlayer::kVoices + 2; ++i) player.noteOn(36, 1.0f);
  CHECK(player.activeVoices() == hit::engine::SamplePlayer::kVoices);
  juce::AudioBuffer<float> out(2, 256);
  out.clear();
  player.render(out, 0, 256);
  CHECK(out.getSample(0, 10) > 0.0f);
  player.setSample(nullptr);
  CHECK(player.activeVoices() == 0);
}

TEST_CASE("a kick through the processor becomes a note out and a bass in", "[engine][processor]") {
  HitProcessor p;
  const double fs = 48000.0;
  const int block = 256;
  p.setPlayConfigDetails(2, 2, fs, block);
  p.prepareToPlay(fs, block);

  auto sig = fixtures::silence(1.0, fs);
  const int onset = 24000;
  fixtures::addDecayingSine(sig, onset, 60.0, fs, -6.0f, 150.0f);

  std::vector<std::pair<int, juce::MidiMessage>> midiOut;
  float energyBefore = 0.0f, energyAfterMinusInput = 0.0f;
  juce::AudioBuffer<float> buf(2, block);
  juce::MidiBuffer midi;
  for (int pos = 0; pos + block <= static_cast<int>(sig.size()); pos += block) {
    for (int i = 0; i < block; ++i) { buf.setSample(0, i, sig[static_cast<size_t>(pos + i)]); buf.setSample(1, i, sig[static_cast<size_t>(pos + i)]); }
    midi.clear();
    p.processBlock(buf, midi);
    for (const auto m : midi) midiOut.emplace_back(pos + m.samplePosition, m.getMessage());
    for (int i = 0; i < block; ++i) {
      const float diff = buf.getSample(0, i) - sig[static_cast<size_t>(pos + i)];  // dry is 100%, so the difference is the engine
      if (pos + i < onset) energyBefore += diff * diff;
      else energyAfterMinusInput += diff * diff;
    }
  }
  REQUIRE(midiOut.size() >= 2);
  CHECK(midiOut[0].second.isNoteOn());
  CHECK(midiOut[0].first >= onset);
  CHECK(midiOut[0].first < onset + 480);  // within 10 ms
  CHECK(midiOut[0].second.getNoteNumber() == 36);  // root, first step of "0 0 7 12"
  CHECK(midiOut[1].second.isNoteOff());
  CHECK(midiOut[1].first - midiOut[0].first == 5760);  // 120 ms fixed length
  CHECK(energyBefore == 0.0f);
  CHECK(energyAfterMinusInput > 0.0f);
  const int noteOns = static_cast<int>(std::count_if(midiOut.begin(), midiOut.end(), [](const auto& m) { return m.second.isNoteOn(); }));
  CHECK(noteOns == 1);
}

TEST_CASE("offsets and the sample path round-trip through the processor API", "[engine][processor]") {
  HitProcessor p;
  p.setOffsets("0, 7 x 12");
  CHECK(hit::state::offsets(p.apvts.state) == "0 7 12");
  p.setSamplePath(juce::File("/definitely/not/here.wav"));
  CHECK(p.sampleError().isNotEmpty());
  CHECK(hit::state::sampleName(p.apvts.state).isEmpty());
  p.clearSample();
  CHECK(p.sampleError().isEmpty());
}
