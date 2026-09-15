#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_extra/juce_gui_extra.h>

#include <functional>
#include <memory>

#include "PluginProcessor.h"
#include "WebBridge.h"

// The editor is a WebView showing the page under plugins/hit/ui. It exists only while
// the window is open; everything it shows comes from the proc.
class HitEditor final : public juce::AudioProcessorEditor, private juce::Timer, private juce::ValueTree::Listener {
public:
  explicit HitEditor(HitProcessor&);
  ~HitEditor() override;

  void paint(juce::Graphics&) override;
  void resized() override;

private:
  class Browser final : public juce::WebBrowserComponent {
  public:
    using WebBrowserComponent::WebBrowserComponent;
    std::function<void(const juce::String&)> onPageLoaded;
    std::function<bool(const juce::String&)> allowUrl;
    bool pageAboutToLoad(const juce::String& url) override { return allowUrl ? allowUrl(url) : true; }
    void pageFinishedLoading(const juce::String& url) override { if (onPageLoaded) onPageLoaded(url); }
  };

  juce::WebBrowserComponent::Options makeOptions();
  void timerCallback() override;
  void valueTreePropertyChanged(juce::ValueTree&, const juce::Identifier&) override;
  void valueTreeChildAdded(juce::ValueTree&, juce::ValueTree&) override {}
  void valueTreeChildRemoved(juce::ValueTree&, juce::ValueTree&, int) override {}
  void valueTreeChildOrderChanged(juce::ValueTree&, int, int) override {}
  void valueTreeParentChanged(juce::ValueTree&) override {}
  void valueTreeRedirected(juce::ValueTree&) override { sendState(); }

  void sendState();
  void sendPresets();

  HitProcessor& proc;
  hit::web::Relays relays;
  Browser browser;
  hit::web::Attachments attachments;
  std::unique_ptr<juce::FileChooser> chooser;
  bool lastModified = false;
  bool lastLearning = false;
  bool pageReady = false;
};
