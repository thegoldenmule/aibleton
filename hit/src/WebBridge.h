#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include <memory>
#include <optional>
#include <vector>

class HitProcessor;

// The pieces between the processor and the WebView page: one relay per
// parameter (built before the browser), one attachment per relay (built after),
// the resource provider that serves the embedded page, and the payloads the
// editor pushes to the page as events.
namespace hit::web {

struct Relays {
  explicit Relays(juce::AudioProcessorValueTreeState& apvts);
  juce::WebBrowserComponent::Options addTo(juce::WebBrowserComponent::Options options);

  std::vector<std::unique_ptr<juce::WebSliderRelay>> sliders;
  std::vector<std::unique_ptr<juce::WebToggleButtonRelay>> toggles;
  std::vector<std::unique_ptr<juce::WebComboBoxRelay>> combos;
  std::vector<juce::RangedAudioParameter*> sliderParams, toggleParams, comboParams;
};

struct Attachments {
  Attachments(Relays& relays, juce::WebBrowserComponent& browser);
  std::vector<std::unique_ptr<juce::WebSliderParameterAttachment>> sliders;
  std::vector<std::unique_ptr<juce::WebToggleButtonParameterAttachment>> toggles;
  std::vector<std::unique_ptr<juce::WebComboBoxParameterAttachment>> combos;
};

// Serves the built page (hit/ui/dist, embedded as HitUiData) for the resource provider.
std::optional<juce::WebBrowserComponent::Resource> resourceFor(const juce::String& path);

// Event payloads.
juce::var stateVar(HitProcessor& processor);
juce::var presetsVar(HitProcessor& processor);
juce::var infoVar(HitProcessor& processor);

} // namespace hit::web
