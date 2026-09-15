#include <catch2/catch_test_macros.hpp>
#include <catch2/matchers/catch_matchers_floating_point.hpp>

#include "PluginProcessor.h"
#include "state/Parameters.h"
#include "state/Presets.h"
#include "state/StateTree.h"

namespace {
struct TempDir {
  juce::File dir = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("hit-presets-" + juce::String(juce::Random::getSystemRandom().nextInt64()));
  ~TempDir() { dir.deleteRecursively(); }
};
float raw(HitProcessor& p, const char* id) { return p.apvts.getRawParameterValue(id)->load(); }
} // namespace

TEST_CASE("eight factory presets are listed in drum order", "[presets]") {
  HitProcessor p;
  TempDir tmp;
  hit::presets::Manager m(p.apvts, tmp.dir);
  const auto all = m.list();
  REQUIRE(all.size() == 8);
  CHECK(all[0].id == "factory:kick");
  CHECK(all[1].name == "Snare");
  CHECK(all[7].id == "factory:kit");
  for (const auto& i : all) { CHECK(i.factory); CHECK(i.description.isNotEmpty()); }
}

TEST_CASE("a factory preset sets the detector and leaves the sound alone unless asked", "[presets]") {
  HitProcessor p;
  TempDir tmp;
  hit::presets::Manager m(p.apvts, tmp.dir);
  p.apvts.getParameter(hit::param::id::engWave)->setValueNotifyingHost(1.0f);  // Saw
  REQUIRE(m.load("factory:hihat"));
  CHECK_THAT(raw(p, hit::param::id::detLowHz), Catch::Matchers::WithinRel(5000.0f, 1e-4f));
  CHECK(raw(p, hit::param::id::velCurve) == 2.0f);   // Hard
  CHECK(raw(p, hit::param::id::engWave) == 2.0f);    // untouched
  CHECK(m.current().id == "factory:hihat");
  CHECK(m.current().factory);
  CHECK_FALSE(m.isModified());

  REQUIRE(m.load("factory:kick", {false, true}));
  CHECK(raw(p, hit::param::id::engWave) == 0.0f);    // the suggested sine
  CHECK_THAT(raw(p, hit::param::id::engD), Catch::Matchers::WithinRel(400.0f, 1e-4f));
  CHECK_FALSE(m.load("factory:nope"));
}

TEST_CASE("modified tracks parameter, offsets and sample changes since the load", "[presets]") {
  HitProcessor p;
  TempDir tmp;
  hit::presets::Manager m(p.apvts, tmp.dir);
  REQUIRE(m.load("factory:snare"));
  CHECK_FALSE(m.isModified());
  p.apvts.getParameter(hit::param::id::detOpen)->setValueNotifyingHost(0.2f);
  CHECK(m.isModified());
  REQUIRE(m.load("factory:snare"));
  CHECK_FALSE(m.isModified());
  p.setOffsets("0 12");
  CHECK(m.isModified());
}

TEST_CASE("user presets save the whole state, list, load, rename and delete", "[presets]") {
  HitProcessor p;
  TempDir tmp;
  hit::presets::Manager m(p.apvts, tmp.dir);
  REQUIRE(m.load("factory:floortom"));
  p.apvts.getParameter(hit::param::id::engWave)->setValueNotifyingHost(1.0f);  // Saw
  p.setOffsets("0 3 7");
  REQUIRE(m.saveUser("My Floor / Tom"));
  CHECK(m.current().name == "My Floor Tom");
  CHECK_FALSE(m.current().factory);
  CHECK_FALSE(m.isModified());
  const auto all = m.list();
  REQUIRE(all.size() == 9);
  CHECK(all[8].id == "user:My Floor Tom");

  // Change things, then load the user preset back.
  REQUIRE(m.load("factory:kick", {false, true}));
  p.setOffsets("0");
  REQUIRE(m.load("user:My Floor Tom"));
  CHECK_THAT(raw(p, hit::param::id::detLowHz), Catch::Matchers::WithinRel(50.0f, 1e-4f));
  CHECK(raw(p, hit::param::id::engWave) == 2.0f);
  CHECK(hit::state::offsets(p.apvts.state) == "0 3 7");

  // Detector-only load keeps the sound and the notes.
  REQUIRE(m.load("factory:kick", {false, true}));
  p.setOffsets("0");
  REQUIRE(m.load("user:My Floor Tom", {true, false}));
  CHECK_THAT(raw(p, hit::param::id::detLowHz), Catch::Matchers::WithinRel(50.0f, 1e-4f));
  CHECK(raw(p, hit::param::id::engWave) == 0.0f);
  CHECK(hit::state::offsets(p.apvts.state) == "0");

  REQUIRE(m.renameUser("user:My Floor Tom", "Floor"));
  CHECK(m.list()[8].id == "user:Floor");
  CHECK_FALSE(m.deleteUser("factory:kick"));
  REQUIRE(m.deleteUser("user:Floor"));
  CHECK(m.list().size() == 8);
  CHECK_FALSE(m.saveUser("   "));
}
