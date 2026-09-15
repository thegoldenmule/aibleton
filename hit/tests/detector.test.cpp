#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <cstdio>

#include "dsp/Detector.h"
#include "fixtures.h"

using fixtures::run;
using hit::dsp::Detector;

TEST_CASE("one kick is one hit, reported at the end of the velocity window", "[detector]") {
  const double fs = GENERATE(44100.0, 48000.0, 96000.0);
  auto sig = fixtures::silence(1.0, fs);
  const int onset = static_cast<int>(fs * 0.25);
  fixtures::addDecayingSine(sig, onset, 60.0, fs, -6.0f);

  Detector det;
  det.prepare(fs);
  det.setParams(fixtures::kickParams());
  const auto hits = run(det, sig, 256);

  REQUIRE(hits.size() == 1);
  const double lagMs = (hits[0].sample - onset) * 1000.0 / fs;
  std::printf("kick lag at %.0f Hz: %.2f ms (band + velocity window)\n", fs, lagMs);
  CHECK(hits[0].sample >= onset);
  CHECK(lagMs < 12.0);
  CHECK(hits[0].peak > hit::dsp::dbToLin(-20.0f));
}

TEST_CASE("a snare burst is detected within a few ms", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(1.0, fs);
  const int onset = 12000;
  fixtures::addSnare(sig, onset, fs, -6.0f);

  Detector det;
  det.prepare(fs);
  det.setParams(fixtures::snareParams());
  const auto hits = run(det, sig, 128);

  REQUIRE(hits.size() == 1);
  const double lagMs = (hits[0].sample - onset) * 1000.0 / fs;
  std::printf("snare lag: %.2f ms\n", lagMs);
  CHECK(lagMs < 6.0);
}

TEST_CASE("hit positions and peaks are identical for every block size", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(2.0, fs);
  for (int i = 0; i < 6; ++i) fixtures::addDecayingSine(sig, 4000 + i * 14000, 55.0, fs, -2.0f - 2.0f * i);
  fixtures::addPink(sig, -40.0f);

  std::vector<fixtures::AbsHit> reference;
  for (const int block : {1, 32, 64, 1000, 4096}) {
    Detector det;
    det.prepare(fs);
    det.setParams(fixtures::kickParams());
    const auto hits = run(det, sig, block);
    REQUIRE(hits.size() == 6);
    if (reference.empty()) { reference = hits; continue; }
    for (size_t i = 0; i < hits.size(); ++i) {
      CHECK(hits[i].sample == reference[i].sample);
      CHECK(hits[i].peak == reference[i].peak);
    }
  }
}

TEST_CASE("the velocity window spans a block boundary", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(0.5, fs);
  fixtures::addSnare(sig, 4000, fs, -3.0f);

  Detector det;
  det.prepare(fs);
  auto p = fixtures::snareParams();
  p.velocityWindowMs = 8.0f;
  det.setParams(p);
  // Block size 4001 puts the fire in the first block and the window end in the second.
  const auto split = run(det, sig, 4001);
  REQUIRE(split.size() == 1);
  CHECK(split[0].sample >= 4001);
  det.reset();
  const auto whole = run(det, sig, static_cast<int>(sig.size()));
  REQUIRE(whole.size() == 1);
  CHECK(split[0].sample == whole[0].sample);
  CHECK(split[0].peak == whole[0].peak);
  CHECK(split[0].peak > hit::dsp::dbToLin(-6.0f));
}

TEST_CASE("retrigger blocks a flam inside the window and admits a roll stroke after it", "[detector]") {
  const double fs = 48000.0;
  Detector det;
  det.prepare(fs);
  auto p = fixtures::snareParams();  // retrigger 28 ms
  det.setParams(p);

  auto close = fixtures::silence(1.0, fs);
  fixtures::addSnare(close, 4000, fs, -3.0f, 20.0f, 1);
  fixtures::addSnare(close, 4000 + hit::dsp::msToSamples(20.0f, fs), fs, -3.0f, 20.0f, 2);
  CHECK(run(det, close, 64).size() == 1);

  det.reset();
  auto roll = fixtures::silence(1.0, fs);
  fixtures::addSnare(roll, 4000, fs, -3.0f, 20.0f, 1);
  fixtures::addSnare(roll, 4000 + hit::dsp::msToSamples(60.0f, fs), fs, -3.0f, 20.0f, 2);
  CHECK(run(det, roll, 64).size() == 2);
}

TEST_CASE("a kick double re-arms on the rise, a long ringing tail does not", "[detector]") {
  const double fs = 48000.0;
  Detector det;
  det.prepare(fs);
  det.setParams(fixtures::kickParams());  // retrigger 50 ms

  auto ring = fixtures::silence(1.5, fs);
  fixtures::addDecayingSine(ring, 4000, 55.0, fs, -3.0f, 300.0f);  // a boomy kick ringing for a second
  CHECK(run(det, ring, 256).size() == 1);

  det.reset();
  auto dbl = fixtures::silence(1.5, fs);
  fixtures::addDecayingSine(dbl, 4000, 55.0, fs, -3.0f, 150.0f);
  fixtures::addDecayingSine(dbl, 4000 + hit::dsp::msToSamples(70.0f, fs), 55.0, fs, -3.0f, 150.0f);
  CHECK(run(det, dbl, 256).size() == 2);
}

TEST_CASE("hysteresis: a level between close and open never re-fires", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(1.0, fs);
  // One real hit, then a steady tone at -26 dB (between close -32 and open -20) for the rest.
  fixtures::addDecayingSine(sig, 2000, 60.0, fs, -6.0f, 20.0f);
  const float tone = hit::dsp::dbToLin(-26.0f);
  for (size_t i = 10000; i < sig.size(); ++i)
    sig[i] += tone * std::sin(2.0f * static_cast<float>(M_PI) * 70.0f * static_cast<float>(i) / static_cast<float>(fs));

  Detector det;
  det.prepare(fs);
  det.setParams(fixtures::kickParams());
  CHECK(run(det, sig, 256).size() == 1);
}

TEST_CASE("pink bleed under the threshold never fires", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(3.0, fs);
  fixtures::addPink(sig, -30.0f);
  Detector det;
  det.prepare(fs);
  det.setParams(fixtures::kickParams());
  CHECK(run(det, sig, 512).empty());
}

TEST_CASE("the bleed guard refuses a quiet hit right after a loud one", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(1.0, fs);
  fixtures::addDecayingSine(sig, 4000, 60.0, fs, 0.0f, 30.0f);
  fixtures::addDecayingSine(sig, 4000 + hit::dsp::msToSamples(150.0f, fs), 60.0, fs, -14.0f, 30.0f);

  auto p = fixtures::kickParams();
  Detector det;
  det.prepare(fs);

  p.bleedGuard = 0.0f;
  det.setParams(p);
  CHECK(run(det, sig, 256).size() == 2);

  det.reset();
  p.bleedGuard = 0.5f;  // -6 dB under the loud hit, well above the -14 dB one
  det.setParams(p);
  CHECK(run(det, sig, 256).size() == 1);
}

TEST_CASE("the reject band refuses a broadband snare on a tom band", "[detector]") {
  const double fs = 48000.0;
  hit::dsp::DetectorParams p;
  p.lowHz = 100; p.highHz = 300; p.openDb = -24; p.closeDb = -36;
  p.attackMs = 0.5f; p.releaseMs = 50; p.holdMs = 50; p.retriggerMs = 45; p.velocityWindowMs = 3;
  p.bleedGuard = 0.0f;
  p.rejectEnabled = true; p.rejectLowHz = 2000; p.rejectHighHz = 5000; p.rejectRatio = 8.0f;

  auto sig = fixtures::silence(1.0, fs);
  fixtures::addDecayingSine(sig, 4000, 150.0, fs, -6.0f);  // the tom
  fixtures::addSnare(sig, 24000, fs, -6.0f);                // snare bleed: body plus crack

  Detector det;
  det.prepare(fs);
  det.setParams(p);
  const auto hits = run(det, sig, 256);
  REQUIRE(hits.size() == 1);
  CHECK(hits[0].sample < 24000);

  det.reset();
  p.rejectEnabled = false;
  det.setParams(p);
  CHECK(run(det, sig, 256).size() == 2);
}

TEST_CASE("velocity peaks grow with level", "[detector]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(2.0, fs);
  const float levels[] = {-30.0f, -20.0f, -10.0f, 0.0f};
  for (int i = 0; i < 4; ++i) fixtures::addDecayingSine(sig, 4000 + i * 20000, 60.0, fs, levels[i]);

  auto p = fixtures::kickParams();
  p.openDb = -40; p.closeDb = -50; p.bleedGuard = 0.0f;
  Detector det;
  det.prepare(fs);
  det.setParams(p);
  const auto hits = run(det, sig, 256);
  REQUIRE(hits.size() == 4);
  for (size_t i = 1; i < hits.size(); ++i) CHECK(hits[i].peak > hits[i - 1].peak);
}

TEST_CASE("learn collects peaks at the floor, plays nothing, and suggests thresholds", "[detector][learn]") {
  const double fs = 48000.0;
  auto sig = fixtures::silence(2.0, fs);
  for (int i = 0; i < 9; ++i) fixtures::addDecayingSine(sig, 4000 + i * 9000, 60.0, fs, -12.0f, 30.0f);

  auto p = fixtures::kickParams();
  p.openDb = 0.0f;  // nothing would fire at the user's threshold
  Detector det;
  det.prepare(fs);
  det.setParams(p);
  det.startLearn(2.0f);
  const auto hits = run(det, sig, 256);
  CHECK(hits.empty());
  CHECK_FALSE(det.learning());
  REQUIRE(det.learnPeakCount() == 9);

  std::vector<float> peaks;
  for (int i = 0; i < det.learnPeakCount(); ++i) peaks.push_back(det.learnPeak(i));
  const auto t = Detector::suggest(peaks.data(), static_cast<int>(peaks.size()));
  CHECK(t.openDb < -24.0f);  // band peaks read well under the -12 dB raw level
  CHECK(t.openDb > -45.0f);
  CHECK(t.closeDb == t.openDb - 10.0f);

  // The suggested thresholds catch the same hits without learn.
  p.openDb = t.openDb; p.closeDb = t.closeDb;
  det.setParams(p);
  det.reset();
  CHECK(run(det, sig, 256).size() == 9);
}

TEST_CASE("lag table for tuning the presets (prints only)", "[detector][diag]") {
  const double fs = 48000.0;
  struct Row { const char* name; double low, high; int stages; };
  const Row rows[] = {
    {"kick 40-120 x2", 40, 120, 2}, {"kick 40-160 x2", 40, 160, 2}, {"kick 40-120 x1", 40, 120, 1},
    {"kick 40-200 x2", 40, 200, 2}, {"kick 40-300 x1", 40, 300, 1},
    {"snare 180-600 x2", 180, 600, 2}, {"snare 120-500 x2", 120, 500, 2},
    {"snare 150-4000 x2", 150, 4000, 2}, {"snare 150-4000 x1", 150, 4000, 1},
  };
  for (const auto& r : rows) {
    auto sig = fixtures::silence(0.5, fs);
    const bool kick = r.low < 100;
    if (kick) fixtures::addDecayingSine(sig, 8000, 60.0, fs, -6.0f, 150.0f);
    else fixtures::addSnare(sig, 8000, fs, -6.0f);
    hit::dsp::DetectorParams p = kick ? fixtures::kickParams() : fixtures::snareParams();
    p.lowHz = static_cast<float>(r.low); p.highHz = static_cast<float>(r.high); p.bandStages = r.stages;
    p.velocityWindowMs = 0.0f;
    Detector det;
    det.prepare(fs);
    det.setParams(p);
    const auto hits = run(det, sig, 256);
    if (hits.empty()) { std::printf("%-20s no hit\n", r.name); continue; }
    std::printf("%-20s detect lag %5.2f ms  band peak %6.1f dB  raw peak %6.1f dB\n", r.name,
                (hits[0].sample - 8000) * 1000.0 / fs, hit::dsp::linToDb(hits[0].bandPeak), hit::dsp::linToDb(hits[0].peak));
  }
  SUCCEED();
}
