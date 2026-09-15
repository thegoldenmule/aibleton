#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

#include <vector>

// Presets. Factory presets are detector presets embedded from
// plugins/hit/presets/factory/*.json: they set the det.* and vel.* parameters and carry
// a suggested sound applied only on request, so switching drums never throws
// away the drummer's sample. User presets are the whole state, saved as JSON in
// ~/Library/Audio/Presets/Golden Mule/Hit/<name>.hitpreset.
namespace hit::presets {

struct Info {
  juce::String id;           // "factory:kick" or "user:<file stem>"
  juce::String name;
  juce::String description;  // factory only
  bool factory = false;
};

struct LoadOptions {
  bool detectorOnly = false;  // user presets: apply only the detector ids
  bool withSound = false;     // factory presets: also apply the suggested sound
};

class Manager {
public:
  static constexpr const char* kExtension = ".hitpreset";

  // `userDir` defaults to the Library location; tests pass a temp dir.
  explicit Manager(juce::AudioProcessorValueTreeState& state, const juce::File& userDir = {});

  std::vector<Info> list() const;
  bool load(const juce::String& id, LoadOptions options = {});
  bool saveUser(const juce::String& name);  // overwrites a user preset of the same name
  bool deleteUser(const juce::String& id);
  bool renameUser(const juce::String& id, const juce::String& newName);

  Info current() const;
  bool isModified() const;
  void snapshot();  // call after the state was replaced from outside (a set reload)

  juce::File userDirectory() const { return dir; }
  static juce::File defaultUserDirectory();

private:
  juce::var factoryJson(const juce::String& slug) const;
  juce::File fileFor(const juce::String& id) const;
  void applyParams(const juce::var& params, const std::vector<const char*>* only);
  void setCurrent(const juce::String& name, bool factory);
  juce::var stateSnapshot() const;

  juce::AudioProcessorValueTreeState& apvts;
  juce::File dir;
  juce::var loaded;  // the state as it was when the current preset was loaded or saved
};

} // namespace hit::presets
