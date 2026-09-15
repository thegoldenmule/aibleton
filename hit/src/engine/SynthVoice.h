#pragma once

#include <juce_audio_basics/juce_audio_basics.h>

#include <cmath>

#include "state/Parameters.h"

namespace hit::engine {

// What every synth voice reads at note start and per block. Written by the
// audio thread before rendering, so plain floats are fine.
struct SynthParams {
  hit::param::Wave wave = hit::param::Wave::Sine;
  float lpfHz = 800.0f;
  float dropSemitones = 12.0f;
  float pitchSemitones = 0.0f;
  float attackMs = 1.0f, decayMs = 300.0f, sustain = 0.0f, releaseMs = 80.0f;
};

struct SynthSound final : public juce::SynthesiserSound {
  bool appliesToNote(int) override { return true; }
  bool appliesToChannel(int) override { return true; }
};

// One bass voice: oscillator with a pitch drop at the start, ADSR, one-pole low-pass.
class SynthVoice final : public juce::SynthesiserVoice {
public:
  explicit SynthVoice(const SynthParams& shared) : params(shared) {}

  bool canPlaySound(juce::SynthesiserSound* s) override { return dynamic_cast<SynthSound*>(s) != nullptr; }

  void setCurrentPlaybackSampleRate(double fs) override {
    SynthesiserVoice::setCurrentPlaybackSampleRate(fs);
    if (fs <= 0.0) return;  // Synthesiser::addVoice passes 0 before prepare
    adsr.setSampleRate(fs);
    // The pitch drop settles in about 60 ms, whatever the decay.
    dropCoef = static_cast<float>(std::exp(-1.0 / (0.06 * fs)));
  }

  void startNote(int midiNote, float velocity, juce::SynthesiserSound*, int) override {
    const double fs = getSampleRate();
    baseHz = static_cast<float>(juce::MidiMessage::getMidiNoteInHertz(midiNote) * std::pow(2.0, params.pitchSemitones / 12.0));
    drop = 1.0f;
    phase = 0.0f;
    level = 0.15f + 0.85f * velocity;
    lpfState = 0.0f;
    lpfCoef = 1.0f - static_cast<float>(std::exp(-2.0 * juce::MathConstants<double>::pi * params.lpfHz / fs));
    adsr.setParameters({params.attackMs * 0.001f, params.decayMs * 0.001f, params.sustain, params.releaseMs * 0.001f});
    adsr.noteOn();
  }

  void stopNote(float, bool allowTailOff) override {
    if (allowTailOff) adsr.noteOff();
    else { adsr.reset(); clearCurrentNote(); }
  }

  void pitchWheelMoved(int) override {}
  void controllerMoved(int, int) override {}

  void renderNextBlock(juce::AudioBuffer<float>& out, int start, int n) override {
    if (!adsr.isActive()) { clearCurrentNote(); return; }
    const float fs = static_cast<float>(getSampleRate());
    const float dropRatio = std::pow(2.0f, params.dropSemitones / 12.0f);
    for (int i = 0; i < n; ++i) {
      const float hz = baseHz * (1.0f + (dropRatio - 1.0f) * drop);
      drop *= dropCoef;
      phase += hz / fs;
      if (phase >= 1.0f) phase -= 1.0f;
      float s;
      switch (params.wave) {
        case hit::param::Wave::Sine: s = std::sin(2.0f * juce::MathConstants<float>::pi * phase); break;
        case hit::param::Wave::Triangle: s = 4.0f * std::fabs(phase - 0.5f) - 1.0f; break;
        case hit::param::Wave::Saw: s = 2.0f * phase - 1.0f; break;
        default: s = 0.0f; break;
      }
      lpfState += lpfCoef * (s - lpfState);
      const float v = lpfState * level * adsr.getNextSample();
      for (int ch = 0; ch < out.getNumChannels(); ++ch) out.addSample(ch, start + i, v);
    }
    if (!adsr.isActive()) clearCurrentNote();
  }

private:
  const SynthParams& params;
  juce::ADSR adsr;
  float baseHz = 55.0f, phase = 0.0f, drop = 0.0f, dropCoef = 0.999f, level = 1.0f;
  float lpfState = 0.0f, lpfCoef = 0.1f;
};

} // namespace hit::engine
