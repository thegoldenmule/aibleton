#pragma once

#include <cmath>
#include <cstdint>
#include <vector>

#include "dsp/Detector.h"
#include "dsp/Units.h"

// Synthetic drum material. Every generator adds into an existing buffer so
// hits and bleed can be layered.
namespace fixtures {

inline std::vector<float> silence(double seconds, double fs) {
  return std::vector<float>(static_cast<size_t>(seconds * fs), 0.0f);
}

// Deterministic white noise in [-1, 1].
struct Lcg {
  uint32_t s;
  explicit Lcg(uint32_t seed) : s(seed) {}
  float next() {
    s = s * 1664525u + 1013904223u;
    return static_cast<float>(s >> 8) / 8388608.0f - 1.0f;
  }
};

// A drum-like hit: a decaying sine starting at its peak (a real transient), with a short attack ramp.
inline void addDecayingSine(std::vector<float>& v, int start, double freqHz, double fs, float ampDb,
                            float tauMs = 80.0f, float attackMs = 0.3f) {
  const float amp = hit::dsp::dbToLin(ampDb);
  const int attack = std::max(1, hit::dsp::msToSamples(attackMs, fs));
  const int len = hit::dsp::msToSamples(tauMs * 6.0f, fs);
  for (int i = 0; i < len && start + i < static_cast<int>(v.size()); ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(fs);
    const float ramp = i < attack ? static_cast<float>(i + 1) / static_cast<float>(attack) : 1.0f;
    const float decay = std::exp(-t / (tauMs * 0.001f));
    v[static_cast<size_t>(start + i)] += amp * ramp * decay * std::cos(2.0f * static_cast<float>(M_PI) * static_cast<float>(freqHz) * t);
  }
}

// A snare-like hit: a 200 Hz body under a broadband noise burst.
inline void addSnare(std::vector<float>& v, int start, double fs, float ampDb, float tauMs = 40.0f, uint32_t seed = 7);

// A snare-like hit: a decaying noise burst.
inline void addNoiseBurst(std::vector<float>& v, int start, double fs, float ampDb, float tauMs = 40.0f, uint32_t seed = 7) {
  const float amp = hit::dsp::dbToLin(ampDb);
  const int len = hit::dsp::msToSamples(tauMs * 6.0f, fs);
  Lcg rng(seed);
  for (int i = 0; i < len && start + i < static_cast<int>(v.size()); ++i) {
    const float t = static_cast<float>(i) / static_cast<float>(fs);
    v[static_cast<size_t>(start + i)] += amp * std::exp(-t / (tauMs * 0.001f)) * rng.next();
  }
}

inline void addSnare(std::vector<float>& v, int start, double fs, float ampDb, float tauMs, uint32_t seed) {
  addNoiseBurst(v, start, fs, ampDb, tauMs, seed);
  addDecayingSine(v, start, 200.0, fs, ampDb, tauMs);
}

// Continuous pink noise (Paul Kellet's filter) at a level, as bleed.
inline void addPink(std::vector<float>& v, float ampDb, uint32_t seed = 99) {
  const float amp = hit::dsp::dbToLin(ampDb);
  Lcg rng(seed);
  float b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (auto& s : v) {
    const float w = rng.next();
    b0 = 0.99886f * b0 + w * 0.0555179f;
    b1 = 0.99332f * b1 + w * 0.0750759f;
    b2 = 0.96900f * b2 + w * 0.1538520f;
    b3 = 0.86650f * b3 + w * 0.3104856f;
    b4 = 0.55000f * b4 + w * 0.5329522f;
    b5 = -0.7616f * b5 - w * 0.0168980f;
    const float pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362f) * 0.11f;
    b6 = w * 0.115926f;
    s += amp * pink;
  }
}

struct AbsHit {
  int sample;  // absolute sample in the signal
  float peak;
  float bandPeak;
};

// Runs the detector over a whole signal in fixed blocks, returning hits at
// absolute positions so results can be compared across block sizes.
inline std::vector<AbsHit> run(hit::dsp::Detector& det, const std::vector<float>& signal, int blockSize) {
  std::vector<AbsHit> hits;
  hit::dsp::Hit buf[64];
  for (int pos = 0; pos < static_cast<int>(signal.size()); pos += blockSize) {
    const int n = std::min(blockSize, static_cast<int>(signal.size()) - pos);
    const int count = det.process(signal.data() + pos, n, buf, 64);
    for (int i = 0; i < count; ++i) hits.push_back({pos + buf[i].offset, buf[i].peak, buf[i].bandPeak});
  }
  return hits;
}

inline hit::dsp::DetectorParams kickParams() {
  hit::dsp::DetectorParams p;
  p.lowHz = 40; p.highHz = 160; p.openDb = -20; p.closeDb = -32;
  p.attackMs = 0.5f; p.releaseMs = 40; p.holdMs = 40; p.retriggerMs = 50;
  p.velocityWindowMs = 4; p.bleedGuard = 0.3f;
  return p;
}

inline hit::dsp::DetectorParams snareParams() {
  hit::dsp::DetectorParams p;
  p.lowHz = 150; p.highHz = 4000; p.openDb = -18; p.closeDb = -30;
  p.attackMs = 0.3f; p.releaseMs = 25; p.holdMs = 25; p.retriggerMs = 28;
  p.velocityWindowMs = 2; p.bleedGuard = 0.4f;
  return p;
}

} // namespace fixtures
