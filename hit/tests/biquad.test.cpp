#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include <cmath>
#include <vector>

#include "dsp/Biquad.h"
#include "dsp/Units.h"

namespace {
// Steady-state gain of a filter at a frequency, in dB, after settling.
template <typename F> float gainDb(F& filter, double freq, double fs) {
  const int settle = static_cast<int>(fs * 0.5), measure = static_cast<int>(fs * 0.5);
  float peak = 0.0f;
  for (int i = 0; i < settle + measure; ++i) {
    const float y = filter.process(std::sin(2.0 * M_PI * freq * i / fs));
    if (i >= settle) peak = std::max(peak, std::fabs(y));
  }
  return hit::dsp::linToDb(peak);
}
} // namespace

TEST_CASE("RBJ lowpass and highpass are -3 dB at the corner and roll off", "[biquad]") {
  const double fs = 48000.0;
  auto lp = hit::dsp::Biquad::lowpass(fs, 1000.0);
  CHECK_THAT(gainDb(lp, 1000.0, fs), Catch::Matchers::WithinAbs(-3.0, 0.3));
  CHECK(gainDb(lp, 100.0, fs) > -0.2f);
  CHECK(gainDb(lp, 8000.0, fs) < -34.0f);

  auto hp = hit::dsp::Biquad::highpass(fs, 1000.0);
  CHECK_THAT(gainDb(hp, 1000.0, fs), Catch::Matchers::WithinAbs(-3.0, 0.3));
  CHECK(gainDb(hp, 10000.0, fs) > -0.2f);
  CHECK(gainDb(hp, 125.0, fs) < -34.0f);
}

TEST_CASE("the kick band passes its fundamental and drops the snare body", "[biquad]") {
  const double fs = 48000.0;
  hit::dsp::BandPair band;
  band.set(fs, 40.0, 120.0);
  CHECK(gainDb(band, 70.0, fs) > -2.0f);
  CHECK(gainDb(band, 250.0, fs) < -20.0f);   // snare body
  CHECK(gainDb(band, 1000.0, fs) < -50.0f);  // snare crack
}

TEST_CASE("the band clamps a corner above Nyquist and a high below low", "[biquad]") {
  hit::dsp::BandPair band;
  band.set(44100.0, 5000.0, 30000.0);
  CHECK(gainDb(band, 8000.0, 44100.0) > -2.0f);
  band.set(44100.0, 500.0, 100.0);  // high < low: high is pushed just above low
  CHECK(gainDb(band, 2000.0, 44100.0) < -20.0f);
}
