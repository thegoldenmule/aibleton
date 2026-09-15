#pragma once

#include <cmath>

#include "Units.h"

namespace hit::dsp {

// Peak follower with separate attack and release, per sample.
struct PeakFollower {
  float attackCoef = 0.0f, releaseCoef = 0.0f, env = 0.0f;

  void set(double sampleRate, float attackMs, float releaseMs) {
    attackCoef = onePoleCoef(attackMs, sampleRate);
    releaseCoef = onePoleCoef(releaseMs, sampleRate);
  }

  void reset() { env = 0.0f; }

  inline float process(float x) {
    const float in = std::fabs(x);
    env = in > env ? attackCoef * (env - in) + in : releaseCoef * (env - in) + in;
    return env;
  }
};

// Peak follower that holds each new peak for `holdMs` before releasing. With
// the hold at one period of the lowest frequency in the band, a decaying tone
// gives a ripple-free, never-rising envelope, so any rise is a new onset.
struct PeakHoldFollower {
  float attackCoef = 0.0f, releaseCoef = 0.0f, env = 0.0f;
  int holdSamples = 0, holdRemaining = 0;

  void set(double sampleRate, float attackMs, float holdMs, float releaseMs) {
    attackCoef = onePoleCoef(attackMs, sampleRate);
    releaseCoef = onePoleCoef(releaseMs, sampleRate);
    holdSamples = msToSamples(holdMs, sampleRate);
  }

  void reset() { env = 0.0f; holdRemaining = 0; }

  inline float process(float x) {
    const float in = std::fabs(x);
    if (in > env) {
      env = attackCoef * (env - in) + in;
      holdRemaining = holdSamples;
    } else if (holdRemaining > 0) {
      --holdRemaining;
    } else {
      env = releaseCoef * (env - in) + in;
    }
    return env;
  }
};

} // namespace hit::dsp
