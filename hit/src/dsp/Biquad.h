#pragma once

#include <algorithm>
#include <cmath>

namespace hit::dsp {

// RBJ cookbook biquad, transposed direct form II.
struct Biquad {
  float b0 = 1.0f, b1 = 0.0f, b2 = 0.0f, a1 = 0.0f, a2 = 0.0f;
  float z1 = 0.0f, z2 = 0.0f;

  static constexpr double kButterworthQ = 0.70710678118654752;

  static double clampHz(double sampleRate, double hz) {
    return std::clamp(hz, 1.0, sampleRate * 0.49);
  }

  static Biquad lowpass(double sampleRate, double hz, double q = kButterworthQ) {
    const double w0 = 2.0 * M_PI * clampHz(sampleRate, hz) / sampleRate;
    const double c = std::cos(w0), alpha = std::sin(w0) / (2.0 * q);
    const double a0 = 1.0 + alpha;
    Biquad f;
    f.b0 = static_cast<float>((1.0 - c) / 2.0 / a0);
    f.b1 = static_cast<float>((1.0 - c) / a0);
    f.b2 = f.b0;
    f.a1 = static_cast<float>(-2.0 * c / a0);
    f.a2 = static_cast<float>((1.0 - alpha) / a0);
    return f;
  }

  static Biquad highpass(double sampleRate, double hz, double q = kButterworthQ) {
    const double w0 = 2.0 * M_PI * clampHz(sampleRate, hz) / sampleRate;
    const double c = std::cos(w0), alpha = std::sin(w0) / (2.0 * q);
    const double a0 = 1.0 + alpha;
    Biquad f;
    f.b0 = static_cast<float>((1.0 + c) / 2.0 / a0);
    f.b1 = static_cast<float>(-(1.0 + c) / a0);
    f.b2 = f.b0;
    f.a1 = static_cast<float>(-2.0 * c / a0);
    f.a2 = static_cast<float>((1.0 - alpha) / a0);
    return f;
  }

  // Keeps the filter state, replaces the coefficients.
  void setCoefficients(const Biquad& other) {
    b0 = other.b0; b1 = other.b1; b2 = other.b2; a1 = other.a1; a2 = other.a2;
  }

  void reset() { z1 = z2 = 0.0f; }

  inline float process(float x) {
    const float y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  }
};

// A band-pass built from a high-pass and a low-pass, each cascaded `stages`
// times (2 stages = 24 dB/oct per side, a Linkwitz-Riley response).
struct BandPair {
  static constexpr int kMaxStages = 2;
  Biquad hp[kMaxStages], lp[kMaxStages];
  int stages = 2;

  void set(double sampleRate, double lowHz, double highHz, int stagesPerSide = 2) {
    stages = std::clamp(stagesPerSide, 1, kMaxStages);
    highHz = std::max(highHz, lowHz * 1.05);
    const Biquad h = Biquad::highpass(sampleRate, lowHz);
    const Biquad l = Biquad::lowpass(sampleRate, highHz);
    for (int i = 0; i < kMaxStages; ++i) { hp[i].setCoefficients(h); lp[i].setCoefficients(l); }
  }

  void reset() {
    for (int i = 0; i < kMaxStages; ++i) { hp[i].reset(); lp[i].reset(); }
  }

  inline float process(float x) {
    for (int i = 0; i < stages; ++i) x = hp[i].process(x);
    for (int i = 0; i < stages; ++i) x = lp[i].process(x);
    return x;
  }
};

} // namespace hit::dsp
