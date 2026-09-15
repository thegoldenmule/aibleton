#include "state/Presets.h"

#include <HitPresetsData.h>

#include "state/Parameters.h"
#include "state/StateTree.h"

namespace hit::presets {

namespace {
constexpr const char* kFactoryOrder[] = {"kick", "snare", "racktom", "floortom", "hihat", "ride", "crash", "kit"};
constexpr const char* kFactoryPrefix = "factory:";
constexpr const char* kUserPrefix = "user:";

juce::String sanitiseName(const juce::String& name) {
  auto legal = juce::File::createLegalFileName(name.trim());
  while (legal.contains("  ")) legal = legal.replace("  ", " ");
  return legal.trim().substring(0, 64);
}
} // namespace

Manager::Manager(juce::AudioProcessorValueTreeState& state, const juce::File& userDir)
    : apvts(state), dir(userDir == juce::File() ? defaultUserDirectory() : userDir) {
  snapshot();
}

juce::File Manager::defaultUserDirectory() {
  return juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory)
      .getChildFile("Audio/Presets/Golden Mule/Hit");
}

juce::var Manager::factoryJson(const juce::String& slug) const {
  int size = 0;
  const auto symbol = slug + "_json";
  if (const char* data = HitPresetsData::getNamedResource(symbol.toRawUTF8(), size))
    return juce::JSON::parse(juce::String::fromUTF8(data, size));
  return {};
}

std::vector<Info> Manager::list() const {
  std::vector<Info> out;
  for (const char* slug : kFactoryOrder) {
    const auto json = factoryJson(slug);
    if (json.isVoid()) continue;
    out.push_back({juce::String(kFactoryPrefix) + slug, json["name"].toString(), json["description"].toString(), true});
  }
  std::vector<Info> users;
  for (const auto& f : dir.findChildFiles(juce::File::findFiles, false, juce::String("*") + kExtension))
    users.push_back({juce::String(kUserPrefix) + f.getFileNameWithoutExtension(), f.getFileNameWithoutExtension(), {}, false});
  std::sort(users.begin(), users.end(), [](const Info& a, const Info& b) { return a.name.compareIgnoreCase(b.name) < 0; });
  out.insert(out.end(), users.begin(), users.end());
  return out;
}

juce::File Manager::fileFor(const juce::String& id) const {
  if (!id.startsWith(kUserPrefix)) return {};
  return dir.getChildFile(sanitiseName(id.fromFirstOccurrenceOf(kUserPrefix, false, false)) + kExtension);
}

void Manager::applyParams(const juce::var& params, const std::vector<const char*>* only) {
  if (auto* obj = params.getDynamicObject()) {
    for (const auto& kv : obj->getProperties()) {
      const auto id = kv.name.toString();
      if (only != nullptr && std::find_if(only->begin(), only->end(), [&](const char* s) { return id == s; }) == only->end()) continue;
      if (auto* p = apvts.getParameter(id)) {
        const float value = static_cast<float>(static_cast<double>(kv.value));
        p->beginChangeGesture();
        p->setValueNotifyingHost(p->convertTo0to1(value));
        p->endChangeGesture();
      }
    }
  }
}

void Manager::setCurrent(const juce::String& name, bool factory) {
  auto node = apvts.state.getChildWithName(hit::state::tag::preset);
  node.setProperty(hit::state::prop::name, name, nullptr);
  node.setProperty(hit::state::prop::factory, factory, nullptr);
  snapshot();
}

bool Manager::load(const juce::String& id, LoadOptions options) {
  if (id.startsWith(kFactoryPrefix)) {
    const auto json = factoryJson(id.fromFirstOccurrenceOf(kFactoryPrefix, false, false));
    if (json.isVoid()) return false;
    const std::vector<const char*> detectorIds(hit::param::kDetectorIds.begin(), hit::param::kDetectorIds.end());
    applyParams(json["params"], &detectorIds);
    if (options.withSound) applyParams(json["sound"], nullptr);
    setCurrent(json["name"].toString(), true);
    return true;
  }
  const auto file = fileFor(id);
  if (!file.existsAsFile()) return false;
  const auto json = juce::JSON::parse(file.loadFileAsString());
  if (json.isVoid()) return false;
  if (options.detectorOnly) {
    const std::vector<const char*> detectorIds(hit::param::kDetectorIds.begin(), hit::param::kDetectorIds.end());
    applyParams(json["params"], &detectorIds);
  } else {
    applyParams(json["params"], nullptr);
    const auto state = json["state"];
    if (state.isObject()) {
      apvts.state.getChildWithName(hit::state::tag::stepper).setProperty(hit::state::prop::offsets, state["offsets"].toString(), nullptr);
      apvts.state.getChildWithName(hit::state::tag::sample).setProperty(hit::state::prop::path, state["samplePath"].toString(), nullptr);
    }
  }
  setCurrent(file.getFileNameWithoutExtension(), false);
  return true;
}

juce::var Manager::stateSnapshot() const {
  auto* params = new juce::DynamicObject();
  for (const char* id : hit::param::kAllIds) params->setProperty(id, apvts.getRawParameterValue(id)->load());
  auto* state = new juce::DynamicObject();
  state->setProperty("offsets", hit::state::offsets(apvts.state));
  state->setProperty("samplePath", hit::state::samplePath(apvts.state));
  auto* root = new juce::DynamicObject();
  root->setProperty("format", 1);
  root->setProperty("kind", "full");
  root->setProperty("params", juce::var(params));
  root->setProperty("state", juce::var(state));
  return juce::var(root);
}

bool Manager::saveUser(const juce::String& name) {
  const auto clean = sanitiseName(name);
  if (clean.isEmpty()) return false;
  if (!dir.exists() && !dir.createDirectory()) return false;
  auto json = stateSnapshot();
  json.getDynamicObject()->setProperty("name", clean);
  const auto file = dir.getChildFile(clean + kExtension);
  if (!file.replaceWithText(juce::JSON::toString(json))) return false;
  setCurrent(clean, false);
  return true;
}

bool Manager::deleteUser(const juce::String& id) {
  const auto file = fileFor(id);
  if (!file.existsAsFile()) return false;
  return file.deleteFile();
}

bool Manager::renameUser(const juce::String& id, const juce::String& newName) {
  const auto file = fileFor(id);
  const auto clean = sanitiseName(newName);
  if (!file.existsAsFile() || clean.isEmpty()) return false;
  const auto target = dir.getChildFile(clean + kExtension);
  if (!file.moveFileTo(target)) return false;
  if (current().name == file.getFileNameWithoutExtension()) setCurrent(clean, false);
  return true;
}

Info Manager::current() const {
  const auto node = apvts.state.getChildWithName(hit::state::tag::preset);
  Info info;
  info.name = node.getProperty(hit::state::prop::name).toString();
  info.factory = static_cast<bool>(node.getProperty(hit::state::prop::factory, false));
  if (info.name.isNotEmpty()) {
    if (info.factory) {
      for (const char* slug : kFactoryOrder)
        if (factoryJson(slug)["name"].toString() == info.name) info.id = juce::String(kFactoryPrefix) + slug;
    } else {
      info.id = juce::String(kUserPrefix) + info.name;
    }
  }
  return info;
}

void Manager::snapshot() { loaded = stateSnapshot(); }

bool Manager::isModified() const {
  if (loaded.isVoid()) return false;
  const auto now = stateSnapshot();
  const auto& a = loaded["params"];
  const auto& b = now["params"];
  for (const char* id : hit::param::kAllIds)
    if (!juce::exactlyEqual(static_cast<float>(static_cast<double>(a[id])), static_cast<float>(static_cast<double>(b[id])))) return true;
  return loaded["state"]["offsets"] != now["state"]["offsets"] || loaded["state"]["samplePath"] != now["state"]["samplePath"];
}

} // namespace hit::presets
