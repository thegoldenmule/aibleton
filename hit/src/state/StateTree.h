#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

// The non-parameter state, as children of apvts.state:
//   HIT     stateVersion
//   SAMPLE  path, name
//   STEPPER offsets ("0 0 7 12")
//   PRESET  name, factory (bool), modified (bool)
namespace hit::state {

constexpr int kStateVersion = 1;

namespace tag {
inline const juce::Identifier hit{"HIT"};
inline const juce::Identifier sample{"SAMPLE"};
inline const juce::Identifier stepper{"STEPPER"};
inline const juce::Identifier preset{"PRESET"};
} // namespace tag

namespace prop {
inline const juce::Identifier stateVersion{"stateVersion"};
inline const juce::Identifier path{"path"};
inline const juce::Identifier name{"name"};
inline const juce::Identifier offsets{"offsets"};
inline const juce::Identifier factory{"factory"};
inline const juce::Identifier modified{"modified"};
} // namespace prop

constexpr const char* kDefaultOffsets = "0 0 7 12";

inline juce::ValueTree child(juce::ValueTree& root, const juce::Identifier& tag) {
  auto c = root.getChildWithName(tag);
  if (!c.isValid()) {
    c = juce::ValueTree{tag};
    root.appendChild(c, nullptr);
  }
  return c;
}

// Makes sure every child exists with its defaults; safe to call on any tree.
inline void ensure(juce::ValueTree& root) {
  auto h = child(root, tag::hit);
  if (!h.hasProperty(prop::stateVersion)) h.setProperty(prop::stateVersion, kStateVersion, nullptr);
  auto s = child(root, tag::sample);
  if (!s.hasProperty(prop::path)) s.setProperty(prop::path, "", nullptr);
  if (!s.hasProperty(prop::name)) s.setProperty(prop::name, "", nullptr);
  auto st = child(root, tag::stepper);
  if (!st.hasProperty(prop::offsets)) st.setProperty(prop::offsets, kDefaultOffsets, nullptr);
  auto p = child(root, tag::preset);
  if (!p.hasProperty(prop::name)) p.setProperty(prop::name, "", nullptr);
  if (!p.hasProperty(prop::factory)) p.setProperty(prop::factory, false, nullptr);
  if (!p.hasProperty(prop::modified)) p.setProperty(prop::modified, false, nullptr);
}

inline int versionOf(const juce::ValueTree& root) {
  return static_cast<int>(root.getChildWithName(tag::hit).getProperty(prop::stateVersion, 0));
}

// Brings an older tree up to kStateVersion. Version 0 is a tree with no HIT child.
inline void migrate(juce::ValueTree& root) {
  const int from = versionOf(root);
  if (from > kStateVersion) return;  // written by a newer build: keep what we understand
  ensure(root);
  root.getChildWithName(tag::hit).setProperty(prop::stateVersion, kStateVersion, nullptr);
}

inline juce::String samplePath(const juce::ValueTree& root) { return root.getChildWithName(tag::sample).getProperty(prop::path).toString(); }
inline juce::String sampleName(const juce::ValueTree& root) { return root.getChildWithName(tag::sample).getProperty(prop::name).toString(); }
inline juce::String offsets(const juce::ValueTree& root) { return root.getChildWithName(tag::stepper).getProperty(prop::offsets).toString(); }
inline juce::String presetName(const juce::ValueTree& root) { return root.getChildWithName(tag::preset).getProperty(prop::name).toString(); }

} // namespace hit::state
