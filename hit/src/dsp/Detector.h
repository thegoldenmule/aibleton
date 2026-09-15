#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <vector>

#include "Biquad.h"
#include "Envelope.h"
#include "Units.h"

namespace hit::dsp {

struct DetectorParams {
  float lowHz = 40.0f, highHz = 120.0f;      // trigger band: decides whether a hit is this drum
  float openDb = -20.0f, closeDb = -32.0f;   // gate thresholds on the band envelope (close clamped <= open)
  float attackMs = 0.5f, releaseMs = 40.0f;  // envelope follower
  float holdMs = 40.0f;                      // gate stays open at least this long
  float retriggerMs = 50.0f;                 // no new hit sooner than this after the last one
  float rearmDb = 4.0f;                      // while the gate is still open, a rise this steep is a new stroke on the ringing drum...
  float riseWindowMs = 2.0f;                 // ...measured over this window (a stroke rises in under a ms; a tail never rises)
  float smoothMs = 0.0f;                     // envelope peak hold; 0 = one period of lowHz, which makes a decaying tone ripple-free
  float velocityWindowMs = 4.0f;             // peak is measured over this window after the fire; the hit is reported at its end
  float bleedGuard = 0.3f;                   // alpha: a hit whose raw peak is under alpha * the recent raw peak is bleed
  float recentPeakDecayMs = 1500.0f;         // how long the recent peak takes to fall to 1%
  bool rejectEnabled = false;                // second band: refuse a hit whose reject-band level is not enough below the trigger band
  float rejectLowHz = 2000.0f, rejectHighHz = 5000.0f;
  float rejectRatio = 8.0f;                  // band peak must exceed the reject envelope * ratio at the end of the velocity window
  int bandStages = 2;                        // biquad stages per side (2 = 24 dB/oct)
};

// A hit, addressed by the sample inside the processed block at which the note should sound.
struct Hit {
  int offset;      // 0..n-1 within the block just processed
  float peak;      // peak of the raw input over the velocity window, linear: how hard it was hit
  float bandPeak;  // peak of the band envelope over the window, linear: what the gate saw
};

// Learn: the thresholds a run of measured band peaks suggests.
struct LearnedThresholds {
  float openDb;
  float closeDb;
};

// Decides whether and when a hit happened. Pure: no allocation after construction,
// no I/O, no dependency on JUCE. One instance per audio stream, mono input.
//
// The band-passed envelope decides *whether* (threshold, hysteresis, hold,
// retrigger, and a rise while still ringing); the raw input decides *how hard*
// (velocity window peak) and whether it was bleed (guard against the recent raw
// peak), because a short hit is over before a narrow band settles and would
// read 10-15 dB low through it. prepare() allocates; process() never does.
class Detector {
public:
  static constexpr int kMaxLearnPeaks = 256;
  static constexpr float kLearnFloorDb = -60.0f;
  static constexpr float kLearnGuard = 0.1f;  // while learning, the band threshold sits 20 dB under the recent band peak
  static constexpr float kMaxRiseWindowMs = 20.0f;
  static constexpr float kRejectReleaseMs = 5.0f;  // the reject envelope reads the *current* high band, so a stick click is gone by the window's end

  void prepare(double sampleRate) {
    fs = sampleRate;
    envHistory.assign(static_cast<size_t>(msToSamples(kMaxRiseWindowMs, fs) + 1), 0.0f);
    apply();
    reset();
  }

  void setParams(const DetectorParams& p) {
    params = p;
    apply();
  }

  const DetectorParams& getParams() const { return params; }

  void reset() {
    band.reset();
    rejectBand.reset();
    env.reset();
    rejectEnv.reset();
    prevEnv = 0.0f;
    prevThr = 0.0f;
    std::fill(envHistory.begin(), envHistory.end(), 0.0f);
    historyWrite = 0;
    open = false;
    holdRemaining = 0;
    sinceLast = retriggerSamples;  // the first hit is never blocked by retrigger
    pendingActive = false;
    pendingRemaining = 0;
    pendingRaw = 0.0f;
    pendingBand = 0.0f;
    recentRaw = 0.0f;
    recentBand = 0.0f;
  }

  // Processes n mono samples; writes up to maxHits hits, each with the offset
  // (within this block) at which the note should start. Returns the count.
  // `firstClose`, when given, receives the offset at which the gate first closed
  // in this block, or -1.
  int process(const float* in, int n, Hit* out, int maxHits, int* firstClose = nullptr) {
    int count = 0;
    if (firstClose) *firstClose = -1;
    for (int i = 0; i < n; ++i) {
      const float x = in[i];
      const float e = env.process(band.process(x));
      if (params.rejectEnabled) rejectEnv.process(rejectBand.process(x));
      // The envelope `riseWindow` ago, for the rise test.
      const float eBefore = envHistory[static_cast<size_t>(historyWrite)];
      envHistory[static_cast<size_t>(historyWrite)] = e;
      if (++historyWrite >= riseWindowSamples) historyWrite = 0;
      recentRaw *= recentDecay;
      recentBand *= recentDecay;

      if (pendingActive) {
        pendingRaw = std::max(pendingRaw, std::fabs(x));
        pendingBand = std::max(pendingBand, e);
        if (--pendingRemaining <= 0) emit(i, out, maxHits, count);
      }

      bool fire = false;
      if (open) {
        // Still ringing: a new stroke is a sharp rise within the rise window.
        // The held-peak envelope of a decaying tail never rises.
        if (--holdRemaining <= 0 && e < closeLin) {
          open = false;
          if (firstClose && *firstClose < 0) *firstClose = i;
        } else if (sinceLast >= retriggerSamples && e > openLin && e > eBefore * rearmRatio) fire = true;
      } else {
        // A hit is an upward crossing of the threshold while rising: a tail that
        // ripples above the threshold without first dropping below it is not one.
        const float thr = learningNow ? std::max(learnFloorLin, kLearnGuard * recentBand) : openLin;
        const bool crossed = prevEnv <= prevThr && e > thr && e > prevEnv;
        prevThr = thr;
        if (crossed && sinceLast >= retriggerSamples) fire = true;
      }
      if (fire) {
        open = true;
        holdRemaining = holdSamples;
        sinceLast = 0;
        pendingActive = true;
        pendingRaw = std::fabs(x);
        pendingBand = e;
        pendingRemaining = velocityWindowSamples;
        if (pendingRemaining <= 0) emit(i, out, maxHits, count);
      }

      prevEnv = e;
      ++sinceLast;

      if (learningNow && --learnRemaining <= 0) learningNow = false;
    }
    return count;
  }

  float envelope() const { return env.env; }
  float envelopeDb() const { return linToDb(env.env); }
  bool isOpen() const { return open; }

  // Learn: listen for `seconds` with the threshold at the floor, collecting band
  // peaks. Read from the message thread: learning(), learnPeakCount(), learnPeak(i).
  void startLearn(float seconds) {
    learnCount.store(0);
    learnRemaining = std::max(1, msToSamples(seconds * 1000.0f, fs));
    learningNow = true;
  }
  void cancelLearn() { learningNow = false; }
  bool learning() const { return learningNow; }
  int learnRemainingSamples() const { return learningNow ? learnRemaining : 0; }
  int learnPeakCount() const { return std::min(learnCount.load(), kMaxLearnPeaks); }
  float learnPeak(int i) const { return learnPeaks[static_cast<size_t>(std::clamp(i, 0, kMaxLearnPeaks - 1))]; }

  // Open sits 6 dB under the median measured band peak, close 10 dB under open.
  static LearnedThresholds suggest(const float* peaksLin, int count) {
    if (count <= 0) return {-20.0f, -32.0f};
    std::array<float, kMaxLearnPeaks> sorted{};
    const int n = std::min(count, kMaxLearnPeaks);
    std::copy(peaksLin, peaksLin + n, sorted.begin());
    std::sort(sorted.begin(), sorted.begin() + n);
    const float median = (n % 2 == 1) ? sorted[static_cast<size_t>(n / 2)]
                                      : 0.5f * (sorted[static_cast<size_t>(n / 2 - 1)] + sorted[static_cast<size_t>(n / 2)]);
    const float openDb = std::clamp(linToDb(median) - 6.0f, -60.0f, 0.0f);
    return {openDb, std::max(-70.0f, openDb - 10.0f)};
  }

private:
  void apply() {
    band.set(fs, params.lowHz, params.highHz, params.bandStages);
    rejectBand.set(fs, params.rejectLowHz, params.rejectHighHz, params.bandStages);
    const float smooth = params.smoothMs > 0.0f ? params.smoothMs : 1000.0f / std::max(1.0f, params.lowHz);
    env.set(fs, params.attackMs, smooth, params.releaseMs);
    rejectEnv.set(fs, params.attackMs, 1000.0f / std::max(1.0f, params.rejectLowHz), kRejectReleaseMs);
    openLin = dbToLin(params.openDb);
    closeLin = dbToLin(std::min(params.closeDb, params.openDb));
    learnFloorLin = dbToLin(kLearnFloorDb);
    holdSamples = msToSamples(params.holdMs, fs);
    retriggerSamples = msToSamples(params.retriggerMs, fs);
    rearmRatio = dbToLin(std::max(0.0f, params.rearmDb));
    riseWindowSamples = std::clamp(msToSamples(params.riseWindowMs, fs), 1, static_cast<int>(envHistory.size()) - 1);
    if (historyWrite >= riseWindowSamples) historyWrite = 0;
    velocityWindowSamples = msToSamples(params.velocityWindowMs, fs);
    recentDecay = onePoleCoef(params.recentPeakDecayMs, fs);
  }

  void emit(int i, Hit* out, int maxHits, int& count) {
    pendingActive = false;
    if (learningNow) {
      recentBand = std::max(recentBand, pendingBand);
      const int idx = learnCount.load();
      if (idx < kMaxLearnPeaks) {
        learnPeaks[static_cast<size_t>(idx)] = pendingBand;
        learnCount.store(idx + 1);
      }
      return;  // learning listens; it does not play
    }
    // Bleed guard: far quieter than what was just played is another drum leaking in.
    if (pendingRaw < params.bleedGuard * recentRaw) return;
    // Reject band: still loud in the reject band at the window's end is the wrong drum.
    if (params.rejectEnabled && pendingBand < rejectEnv.env * params.rejectRatio) return;
    recentRaw = std::max(recentRaw, pendingRaw);
    recentBand = std::max(recentBand, pendingBand);
    if (count < maxHits) out[count++] = Hit{i, pendingRaw, pendingBand};
  }

  double fs = 48000.0;
  DetectorParams params;

  BandPair band, rejectBand;
  PeakHoldFollower env, rejectEnv;
  float prevEnv = 0.0f;
  float prevThr = 0.0f;
  std::vector<float> envHistory{0.0f, 0.0f};
  int historyWrite = 0;
  int riseWindowSamples = 1;

  float openLin = 0.1f, closeLin = 0.025f, learnFloorLin = 0.001f;
  int holdSamples = 0, retriggerSamples = 0, velocityWindowSamples = 0;
  float recentDecay = 0.0f;
  float rearmRatio = 3.16f;

  bool open = false;
  int holdRemaining = 0;
  int sinceLast = 0;
  bool pendingActive = false;
  int pendingRemaining = 0;
  float pendingRaw = 0.0f;
  float pendingBand = 0.0f;
  float recentRaw = 0.0f;
  float recentBand = 0.0f;

  bool learningNow = false;
  int learnRemaining = 0;
  std::array<float, kMaxLearnPeaks> learnPeaks{};
  std::atomic<int> learnCount{0};
};

} // namespace hit::dsp
