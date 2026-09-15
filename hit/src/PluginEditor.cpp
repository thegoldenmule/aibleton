#include "PluginEditor.h"

#include "dsp/Units.h"
#include "state/StateTree.h"

namespace {
constexpr int kWidth = 720, kHeight = 480;
constexpr const char* kDevServer = "http://localhost:5173/";
} // namespace

HitEditor::HitEditor(HitProcessor& p)
    : AudioProcessorEditor(p), proc(p), relays(p.apvts), browser(makeOptions()), attachments(relays, browser) {
  addAndMakeVisible(browser);
  setResizable(true, true);
  setResizeLimits(640, 427, 1080, 720);
  if (auto* c = getConstrainer()) c->setFixedAspectRatio(static_cast<double>(kWidth) / kHeight);
  setSize(kWidth, kHeight);

  // WebKit reports intermediate loads (about:blank) too; only our page carries the bridge.
  const juce::String root = juce::WebBrowserComponent::getResourceProviderRoot();
  browser.onPageLoaded = [this, root](const juce::String& url) {
    if (!(url.startsWith(root) || url.startsWith(kDevServer))) return;
    pageReady = true;
    sendPresets();
    sendState();
  };
  browser.allowUrl = [root](const juce::String& url) { return url.startsWith(root) || url.startsWith(kDevServer); };

  proc.apvts.state.addListener(this);
#if HIT_DEV_SERVER && JUCE_DEBUG
  browser.goToURL(kDevServer);
#else
  browser.goToURL(root);
#endif
  startTimerHz(30);
}

HitEditor::~HitEditor() {
  stopTimer();
  proc.apvts.state.removeListener(this);
}

juce::WebBrowserComponent::Options HitEditor::makeOptions() {
  using juce::var;
  std::optional<juce::String> devOrigin;
#if HIT_DEV_SERVER && JUCE_DEBUG
  devOrigin = juce::URL(kDevServer).getOrigin();
#endif
  auto options =
      juce::WebBrowserComponent::Options{}
          .withNativeIntegrationEnabled()
          .withKeepPageLoadedWhenBrowserIsHidden()
          .withResourceProvider(hit::web::resourceFor, devOrigin)
          .withInitialisationData("hit", hit::web::infoVar(proc))
          .withNativeFunction("getState", [this](const juce::Array<var>&, auto complete) { complete(hit::web::stateVar(proc)); })
          .withNativeFunction("getPresets", [this](const juce::Array<var>&, auto complete) { complete(hit::web::presetsVar(proc)); })
          .withNativeFunction("chooseSample",
                              [this](const juce::Array<var>&, auto complete) {
                                chooser = std::make_unique<juce::FileChooser>("Choose a one-shot sample", juce::File{}, "*.wav;*.aif;*.aiff;*.flac;*.mp3");
                                chooser->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                                                     [this, complete](const juce::FileChooser& fc) {
                                                       const auto file = fc.getResult();
                                                       if (file.existsAsFile()) proc.setSamplePath(file);
                                                       complete(var(file.getFileName()));
                                                     });
                              })
          .withNativeFunction("clearSample", [this](const juce::Array<var>&, auto complete) { proc.clearSample(); complete(var()); })
          .withNativeFunction("setOffsets",
                              [this](const juce::Array<var>& args, auto complete) {
                                proc.setOffsets(args.size() > 0 ? args[0].toString() : juce::String());
                                complete(var(hit::state::offsets(proc.apvts.state)));
                              })
          .withNativeFunction("loadPreset",
                              [this](const juce::Array<var>& args, auto complete) {
                                hit::presets::LoadOptions o;
                                o.detectorOnly = args.size() > 1 && static_cast<bool>(args[1]);
                                o.withSound = args.size() > 2 && static_cast<bool>(args[2]);
                                const bool ok = args.size() > 0 && proc.presets.load(args[0].toString(), o);
                                sendState();
                                complete(var(ok));
                              })
          .withNativeFunction("savePreset",
                              [this](const juce::Array<var>& args, auto complete) {
                                const bool ok = args.size() > 0 && proc.presets.saveUser(args[0].toString());
                                sendPresets();
                                sendState();
                                complete(var(ok));
                              })
          .withNativeFunction("deletePreset",
                              [this](const juce::Array<var>& args, auto complete) {
                                const bool ok = args.size() > 0 && proc.presets.deleteUser(args[0].toString());
                                sendPresets();
                                complete(var(ok));
                              })
          .withNativeFunction("startLearn", [this](const juce::Array<var>&, auto complete) { proc.startLearn(); complete(var()); });
  return relays.addTo(options);
}

void HitEditor::paint(juce::Graphics& g) { g.fillAll(juce::Colour(0xff0e0e10)); }

void HitEditor::resized() { browser.setBounds(getLocalBounds()); }

void HitEditor::timerCallback() {
  if (!pageReady) return;
  auto& fifo = proc.fifo;
  HitFifo::Item items[HitFifo::kSize];
  const int n = fifo.drain(items, HitFifo::kSize);
  for (int i = 0; i < n; ++i) {
    auto* o = new juce::DynamicObject();
    o->setProperty("velocity", items[i].velocity);
    o->setProperty("note", items[i].note);
    o->setProperty("step", items[i].step);
    browser.emitEventIfBrowserIsVisible("hit", juce::var(o));
  }
  auto* m = new juce::DynamicObject();
  m->setProperty("peak", hit::dsp::linToDb(fifo.inputPeak.load()));
  m->setProperty("env", fifo.envelopeDb.load());
  m->setProperty("gate", fifo.gateOpen.load());
  m->setProperty("step", fifo.stepIndex.load());
  browser.emitEventIfBrowserIsVisible("meter", juce::var(m));

  const bool modified = proc.presets.isModified();
  const bool learning = proc.isLearning();
  if (modified != lastModified || learning != lastLearning) {
    lastModified = modified;
    lastLearning = learning;
    sendState();
  }
}

void HitEditor::valueTreePropertyChanged(juce::ValueTree&, const juce::Identifier&) { sendState(); }

void HitEditor::sendState() {
  if (!pageReady) return;
  lastModified = proc.presets.isModified();
  lastLearning = proc.isLearning();
  browser.emitEventIfBrowserIsVisible("state", hit::web::stateVar(proc));
}

void HitEditor::sendPresets() {
  if (!pageReady) return;
  browser.emitEventIfBrowserIsVisible("presets", hit::web::presetsVar(proc));
}
