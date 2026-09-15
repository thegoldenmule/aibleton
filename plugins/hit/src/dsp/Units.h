#pragma once

#include <cmath>

namespace hit::dsp {

inline float dbToLin(float db) { return std::pow(10.0f, db / 20.0f); }
inline float linToDb(float lin) { return lin > 1e-9f ? 20.0f * std::log10(lin) : -180.0f; }

// Samples for a time in milliseconds at a sample rate, never negative.
inline int msToSamples(float ms, double sampleRate) {
  return ms <= 0.0f ? 0 : static_cast<int>(std::lround(ms * 0.001 * sampleRate));
}

// One-pole coefficient that reaches 99% of a step in `ms` (musicdsp's envelope follower).
inline float onePoleCoef(float ms, double sampleRate) {
  if (ms <= 0.0f) return 0.0f;
  return std::exp(std::log(0.01f) / static_cast<float>(ms * sampleRate * 0.001));
}

} // namespace hit::dsp
