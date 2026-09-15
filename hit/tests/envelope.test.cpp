#include <catch2/catch_test_macros.hpp>

#include "dsp/Envelope.h"

TEST_CASE("the peak follower reaches 99% within its attack and decays within its release", "[envelope]") {
  const double fs = 48000.0;
  hit::dsp::PeakFollower env;
  env.set(fs, 1.0f, 10.0f);
  const int attack = hit::dsp::msToSamples(1.0f, fs), release = hit::dsp::msToSamples(10.0f, fs);
  float e = 0.0f;
  for (int i = 0; i < attack; ++i) e = env.process(1.0f);
  CHECK(e >= 0.985f);
  for (int i = 0; i < release; ++i) e = env.process(0.0f);
  CHECK(e <= 0.015f);
}

TEST_CASE("a zero attack tracks the input instantly", "[envelope]") {
  hit::dsp::PeakFollower env;
  env.set(48000.0, 0.0f, 10.0f);
  CHECK(env.process(-0.5f) == 0.5f);
}
