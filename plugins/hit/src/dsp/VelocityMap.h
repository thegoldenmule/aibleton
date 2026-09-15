#pragma once

#include <algorithm>
#include <cmath>

#include "Units.h"

namespace hit::dsp {

enum class VelocityCurve { Linear = 0, Soft, Hard, Fixed };

// Maps a hit's peak (linear) onto MIDI velocity. The floor is the open threshold:
// a hit that barely opened the gate is `minVel`, a full-scale hit is `maxVel`.
struct VelocityMap {
  static float normalise(float peakLin, float floorDb) {
    const float peakDb = linToDb(peakLin);
    const float span = std::max(1.0f, 0.0f - floorDb);
    return std::clamp((peakDb - floorDb) / span, 0.0f, 1.0f);
  }

  static float shape(float norm, VelocityCurve curve) {
    switch (curve) {
      case VelocityCurve::Linear: return norm;
      case VelocityCurve::Soft: return std::sqrt(norm);
      case VelocityCurve::Hard: return norm * norm;
      case VelocityCurve::Fixed: return 1.0f;
    }
    return norm;
  }

  static int map(float peakLin, float floorDb, VelocityCurve curve, int minVel, int maxVel) {
    minVel = std::clamp(minVel, 1, 127);
    maxVel = std::clamp(maxVel, minVel, 127);
    const float v = static_cast<float>(minVel) + shape(normalise(peakLin, floorDb), curve) * static_cast<float>(maxVel - minVel);
    return std::clamp(static_cast<int>(std::lround(v)), 1, 127);
  }
};

} // namespace hit::dsp
