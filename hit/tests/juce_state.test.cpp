#include <catch2/catch_test_macros.hpp>

#include <juce_audio_processors/juce_audio_processors.h>

#include <fstream>
#include <regex>
#include <set>
#include <string>

#include "PluginProcessor.h"
#include "state/Parameters.h"
#include "state/StateTree.h"

TEST_CASE("every parameter id is unique and present in the layout", "[state]") {
  HitProcessor p;
  std::set<std::string> seen;
  for (const char* id : hit::param::kAllIds) {
    CHECK(seen.insert(id).second);
    CHECK(p.apvts.getParameter(id) != nullptr);
  }
  CHECK(p.getParameters().size() == static_cast<int>(hit::param::kAllIds.size()));
}

TEST_CASE("the TypeScript id mirror matches the C++ list", "[state]") {
  std::ifstream in(HIT_UI_IDS_PATH);
  REQUIRE(in.good());
  const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  std::set<std::string> ts;
  const std::regex quoted("\"([a-z]+\\.[A-Za-z]+)\"");
  for (auto it = std::sregex_iterator(text.begin(), text.end(), quoted); it != std::sregex_iterator(); ++it) ts.insert((*it)[1]);
  std::set<std::string> cpp(hit::param::kAllIds.begin(), hit::param::kAllIds.end());
  CHECK(ts == cpp);
}

TEST_CASE("state round-trips through getStateInformation with its children", "[state]") {
  HitProcessor a;
  a.apvts.getParameter(hit::param::id::detOpen)->setValueNotifyingHost(
      a.apvts.getParameter(hit::param::id::detOpen)->convertTo0to1(-33.0f));
  a.apvts.getParameter(hit::param::id::stepMode)->setValueNotifyingHost(1.0f);  // As written
  a.apvts.state.getChildWithName(hit::state::tag::stepper).setProperty(hit::state::prop::offsets, "0 5 -7", nullptr);
  a.apvts.state.getChildWithName(hit::state::tag::sample).setProperty(hit::state::prop::path, "/tmp/kick.wav", nullptr);

  juce::MemoryBlock blob;
  a.getStateInformation(blob);

  HitProcessor b;
  b.setStateInformation(blob.getData(), static_cast<int>(blob.getSize()));
  CHECK(juce::exactlyEqual(b.apvts.getRawParameterValue(hit::param::id::detOpen)->load(), -33.0f));
  CHECK(juce::exactlyEqual(b.apvts.getRawParameterValue(hit::param::id::stepMode)->load(), 3.0f));
  CHECK(hit::state::offsets(b.apvts.state) == "0 5 -7");
  CHECK(hit::state::samplePath(b.apvts.state) == "/tmp/kick.wav");
  CHECK(hit::state::versionOf(b.apvts.state) == hit::state::kStateVersion);
}

TEST_CASE("a tree without the HIT child migrates to the current version with defaults", "[state]") {
  juce::ValueTree old{"Hit"};
  CHECK(hit::state::versionOf(old) == 0);
  hit::state::migrate(old);
  CHECK(hit::state::versionOf(old) == hit::state::kStateVersion);
  CHECK(hit::state::offsets(old) == hit::state::kDefaultOffsets);
  CHECK(hit::state::samplePath(old).isEmpty());
}

TEST_CASE("garbage state is ignored rather than crashed on", "[state]") {
  HitProcessor p;
  const char junk[] = "not a state";
  p.setStateInformation(junk, sizeof(junk));
  CHECK(hit::state::offsets(p.apvts.state) == hit::state::kDefaultOffsets);
}
