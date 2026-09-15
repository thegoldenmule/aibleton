#include <catch2/catch_test_macros.hpp>

#include "dsp/Units.h"
#include "dsp/VelocityMap.h"

using hit::dsp::VelocityCurve;
using hit::dsp::VelocityMap;

TEST_CASE("velocity spans min at the threshold to max at full scale", "[velocity]") {
  CHECK(VelocityMap::map(hit::dsp::dbToLin(-20.0f), -20.0f, VelocityCurve::Linear, 30, 127) == 30);
  CHECK(VelocityMap::map(1.0f, -20.0f, VelocityCurve::Linear, 30, 127) == 127);
  CHECK(VelocityMap::map(hit::dsp::dbToLin(-10.0f), -20.0f, VelocityCurve::Linear, 30, 127) == 79);
  CHECK(VelocityMap::map(0.0f, -20.0f, VelocityCurve::Linear, 30, 127) == 30);  // below the floor clamps
}

TEST_CASE("soft boosts quiet hits, hard suppresses them, fixed ignores them", "[velocity]") {
  const float half = hit::dsp::dbToLin(-10.0f);
  const int linear = VelocityMap::map(half, -20.0f, VelocityCurve::Linear, 1, 127);
  CHECK(VelocityMap::map(half, -20.0f, VelocityCurve::Soft, 1, 127) > linear);
  CHECK(VelocityMap::map(half, -20.0f, VelocityCurve::Hard, 1, 127) < linear);
  CHECK(VelocityMap::map(0.0f, -20.0f, VelocityCurve::Fixed, 1, 100) == 100);
}

TEST_CASE("velocity is monotonic in level", "[velocity]") {
  int last = 0;
  for (float db = -30.0f; db <= 0.0f; db += 2.0f) {
    const int v = VelocityMap::map(hit::dsp::dbToLin(db), -30.0f, VelocityCurve::Soft, 1, 127);
    CHECK(v >= last);
    last = v;
  }
  CHECK(last == 127);
}
