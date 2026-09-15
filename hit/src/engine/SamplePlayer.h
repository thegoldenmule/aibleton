#pragma once

#include <juce_audio_basics/juce_audio_basics.h>

#include <array>
#include <cmath>
#include <memory>

namespace hit::engine {

// A loaded sample. Immutable once built; the processor swaps whole instances.
struct SampleData {
  juce::AudioBuffer<float> buffer;
  double sourceSampleRate = 44100.0;
  juce::String name;
  int rootNote = 36;  // the note the sample is played back unshifted at (C2)
};

// Polyphonic one-shot player. Never allocates while rendering; the sample it
// reads is set between blocks by whoever owns the swap lock.
class SamplePlayer {
public:
  static constexpr int kVoices = 4;

  void prepare(double fs) { sampleRate = fs; stopAll(); }

  // Called under the swap lock, so no voice can be mid-read of the old sample.
  void setSample(const SampleData* s) { sample = s; stopAll(); }
  const SampleData* getSample() const { return sample; }

  void setPitch(float semitones) { pitchSemitones = semitones; }
  void setRelease(float ms) { releaseCoef = ms <= 0.0f ? 0.0f : static_cast<float>(std::exp(std::log(0.01) / (ms * 0.001 * sampleRate))); }

  void stopAll() {
    for (auto& v : voices) v.active = false;
  }

  void noteOn(int midiNote, float velocity) {
    if (sample == nullptr || sample->buffer.getNumSamples() == 0) return;
    Voice* v = nullptr;
    for (auto& c : voices) if (!c.active) { v = &c; break; }
    if (v == nullptr) {  // steal the one furthest along
      v = &voices[0];
      for (auto& c : voices) if (c.position > v->position) v = &c;
    }
    v->active = true;
    v->releasing = false;
    v->position = 0.0;
    v->gain = 0.15f + 0.85f * velocity;
    v->env = 1.0f;
    v->rate = (sample->sourceSampleRate / sampleRate) * std::pow(2.0, (static_cast<double>(midiNote - sample->rootNote) + static_cast<double>(pitchSemitones)) / 12.0);
  }

  void noteOff(int) {
    // One-shots ring out; the release only shortens them when asked (see Engine).
  }

  void releaseAll() {
    for (auto& v : voices) if (v.active) v.releasing = true;
  }

  void render(juce::AudioBuffer<float>& out, int start, int n) {
    if (sample == nullptr) return;
    const auto& buf = sample->buffer;
    const int len = buf.getNumSamples();
    const int srcChannels = buf.getNumChannels();
    for (auto& v : voices) {
      if (!v.active) continue;
      for (int i = 0; i < n; ++i) {
        const int idx = static_cast<int>(v.position);
        if (idx + 1 >= len) { v.active = false; break; }
        const float frac = static_cast<float>(v.position - idx);
        if (v.releasing) {
          v.env *= releaseCoef;
          if (v.env < 1e-4f) { v.active = false; break; }
        }
        const float g = v.gain * v.env;
        for (int ch = 0; ch < out.getNumChannels(); ++ch) {
          const float* src = buf.getReadPointer(juce::jmin(ch, srcChannels - 1));
          const float s = src[idx] + frac * (src[idx + 1] - src[idx]);
          out.addSample(ch, start + i, s * g);
        }
        v.position += v.rate;
      }
    }
  }

  int activeVoices() const {
    int c = 0;
    for (const auto& v : voices) c += v.active ? 1 : 0;
    return c;
  }

private:
  struct Voice {
    bool active = false, releasing = false;
    double position = 0.0, rate = 1.0;
    float gain = 1.0f, env = 1.0f;
  };
  std::array<Voice, kVoices> voices{};
  const SampleData* sample = nullptr;
  double sampleRate = 48000.0;
  float pitchSemitones = 0.0f;
  float releaseCoef = 0.0f;
};

} // namespace hit::engine
