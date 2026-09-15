#include "WebBridge.h"

#include <HitUiData.h>

#include "PluginProcessor.h"
#include "state/Parameters.h"
#include "state/StateTree.h"

namespace hit::web {

Relays::Relays(juce::AudioProcessorValueTreeState& apvts) {
  for (const char* id : hit::param::kAllIds) {
    auto* p = apvts.getParameter(id);
    jassert(p != nullptr);
    if (dynamic_cast<juce::AudioParameterBool*>(p) != nullptr) {
      toggles.push_back(std::make_unique<juce::WebToggleButtonRelay>(id));
      toggleParams.push_back(p);
    } else if (dynamic_cast<juce::AudioParameterChoice*>(p) != nullptr) {
      combos.push_back(std::make_unique<juce::WebComboBoxRelay>(id));
      comboParams.push_back(p);
    } else {
      sliders.push_back(std::make_unique<juce::WebSliderRelay>(id));
      sliderParams.push_back(p);
    }
  }
}

juce::WebBrowserComponent::Options Relays::addTo(juce::WebBrowserComponent::Options options) {
  for (auto& r : sliders) options = options.withOptionsFrom(*r);
  for (auto& r : toggles) options = options.withOptionsFrom(*r);
  for (auto& r : combos) options = options.withOptionsFrom(*r);
  return options;
}

Attachments::Attachments(Relays& relays, juce::WebBrowserComponent&) {
  for (size_t i = 0; i < relays.sliders.size(); ++i)
    sliders.push_back(std::make_unique<juce::WebSliderParameterAttachment>(*relays.sliderParams[i], *relays.sliders[i], nullptr));
  for (size_t i = 0; i < relays.toggles.size(); ++i)
    toggles.push_back(std::make_unique<juce::WebToggleButtonParameterAttachment>(*relays.toggleParams[i], *relays.toggles[i], nullptr));
  for (size_t i = 0; i < relays.combos.size(); ++i)
    combos.push_back(std::make_unique<juce::WebComboBoxParameterAttachment>(*relays.comboParams[i], *relays.combos[i], nullptr));
}

namespace {
juce::String mimeFor(const juce::String& ext) {
  if (ext == "html") return "text/html";
  if (ext == "js" || ext == "mjs") return "text/javascript";
  if (ext == "css") return "text/css";
  if (ext == "json") return "application/json";
  if (ext == "svg") return "image/svg+xml";
  if (ext == "png") return "image/png";
  if (ext == "woff2") return "font/woff2";
  return "application/octet-stream";
}
} // namespace

std::optional<juce::WebBrowserComponent::Resource> resourceFor(const juce::String& pathIn) {
  auto path = pathIn.trimCharactersAtStart("/");
  if (path.isEmpty()) path = "index.html";
  // BinaryData names a resource after its file name: assets/index.js -> index_js.
  const auto name = path.fromLastOccurrenceOf("/", false, false);
  const auto symbol = name.replaceCharacter('.', '_').replaceCharacter('-', '_');
  int size = 0;
  const char* data = HitUiData::getNamedResource(symbol.toRawUTF8(), size);
  if (data == nullptr) return std::nullopt;
  juce::WebBrowserComponent::Resource r;
  r.data.assign(reinterpret_cast<const std::byte*>(data), reinterpret_cast<const std::byte*>(data) + size);
  r.mimeType = mimeFor(name.fromLastOccurrenceOf(".", false, false).toLowerCase());
  return r;
}

juce::var stateVar(HitProcessor& processor) {
  auto* o = new juce::DynamicObject();
  const auto& state = processor.apvts.state;
  o->setProperty("samplePath", hit::state::samplePath(state));
  o->setProperty("sampleName", hit::state::sampleName(state));
  o->setProperty("sampleError", processor.sampleError());
  o->setProperty("offsets", hit::state::offsets(state));
  const auto current = processor.presets.current();
  auto* preset = new juce::DynamicObject();
  preset->setProperty("id", current.id);
  preset->setProperty("name", current.name);
  preset->setProperty("factory", current.factory);
  o->setProperty("preset", juce::var(preset));
  o->setProperty("modified", processor.presets.isModified());
  o->setProperty("learning", processor.isLearning());
  return juce::var(o);
}

juce::var presetsVar(HitProcessor& processor) {
  juce::Array<juce::var> items;
  for (const auto& info : processor.presets.list()) {
    auto* p = new juce::DynamicObject();
    p->setProperty("id", info.id);
    p->setProperty("name", info.name);
    p->setProperty("description", info.description);
    p->setProperty("factory", info.factory);
    items.add(juce::var(p));
  }
  auto* o = new juce::DynamicObject();
  o->setProperty("items", items);
  return juce::var(o);
}

juce::var infoVar(HitProcessor& processor) {
  auto* o = new juce::DynamicObject();
  o->setProperty("version", JucePlugin_VersionString);
  o->setProperty("midiOut", processor.midiOutAvailable());
  o->setProperty("format", juce::AudioProcessor::getWrapperTypeDescription(processor.wrapperType));
  return juce::var(o);
}

} // namespace hit::web
