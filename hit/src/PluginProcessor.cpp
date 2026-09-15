#include "PluginProcessor.h"

#if !defined(HIT_NO_PLUGIN_ENTRY)
#include "PluginEditor.h"
#endif

#include "dsp/Units.h"
#include "dsp/VelocityMap.h"
#include "state/StateTree.h"

namespace {
constexpr float kLearnSeconds = 8.0f;
constexpr float kMaxLookaheadMs = 10.0f;
constexpr float kGateCloseCapSeconds = 2.0f;
constexpr int kMaxHitsPerBlock = 32;
} // namespace

HitProcessor::HitProcessor()
    : AudioProcessor(BusesProperties()
                         .withInput("Input", juce::AudioChannelSet::stereo(), true)
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      apvts(*this, nullptr, "Hit", hit::param::createLayout()),
      presets(apvts),
      refs(apvts) {
  formats.registerBasicFormats();
  hit::state::ensure(apvts.state);
  attachToState();
  apvts.addParameterListener(hit::param::id::detLookahead, this);
  lastDetectorParams = hit::param::detectorParams(refs);
  detector.setParams(lastDetectorParams);
  applyOffsetsFromState();
}

HitProcessor::~HitProcessor() {
  stopTimer();
  cancelPendingUpdate();
  apvts.removeParameterListener(hit::param::id::detLookahead, this);
  apvts.state.removeListener(this);
}

// ---------------------------------------------------------------- lifecycle

void HitProcessor::prepareToPlay(double fs, int samplesPerBlock) {
  sampleRate = fs;
  maxBlock = juce::jmax(1, samplesPerBlock);
  mono.assign(static_cast<size_t>(maxBlock), 0.0f);
  detector.prepare(fs);
  detector.setParams(lastDetectorParams);
  engine.prepare(fs, maxBlock);
  for (auto& d : dryDelay) d.prepare(hit::dsp::msToSamples(kMaxLookaheadMs, fs) + 1);
  scheduler.reset();
  sampleClock = 0;
  updateLatency();
}

void HitProcessor::releaseResources() {}

void HitProcessor::reset() {
  detector.reset();
  scheduler.reset();
  engine.reset();
  for (auto& d : dryDelay) d.reset();
}

bool HitProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
  const auto& out = layouts.getMainOutputChannelSet();
  if (out != juce::AudioChannelSet::mono() && out != juce::AudioChannelSet::stereo()) return false;
  return layouts.getMainInputChannelSet() == out;
}

// ---------------------------------------------------------------- audio

void HitProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) {
  juce::ScopedNoDenormals noDenormals;
  using namespace hit::param;
  midi.clear();
  const int n = buffer.getNumSamples();
  const int inChannels = juce::jmin(getTotalNumInputChannels(), buffer.getNumChannels());
  const int outChannels = juce::jmin(getTotalNumOutputChannels(), buffer.getNumChannels());
  if (n == 0) return;
  if (n > static_cast<int>(mono.size())) mono.assign(static_cast<size_t>(n), 0.0f);  // a host lied about its max block

  // Parameters, once per block.
  const auto dp = detectorParams(refs);
  if (dp != lastDetectorParams) { lastDetectorParams = dp; detector.setParams(dp); }
  const int lookahead = hit::dsp::msToSamples(refs.get(id::detLookahead), sampleRate);
  for (auto& d : dryDelay) d.setDelay(lookahead);

  const auto noteOffMode = static_cast<hit::midi::NoteOffMode>(static_cast<int>(refs.get(id::midiNoteOff)));
  scheduler.setMode(noteOffMode);
  scheduler.setLength(hit::dsp::msToSamples(refs.get(id::midiLen), sampleRate));
  scheduler.setCap(static_cast<int>(kGateCloseCapSeconds * sampleRate));

  engine.setMode(static_cast<EngineMode>(static_cast<int>(refs.get(id::engMode))));
  auto& sp = engine.synthParameters();
  sp.wave = static_cast<Wave>(static_cast<int>(refs.get(id::engWave)));
  sp.lpfHz = refs.get(id::engLpf);
  sp.dropSemitones = refs.get(id::engDrop);
  sp.pitchSemitones = refs.get(id::engPitch);
  sp.attackMs = refs.get(id::engA);
  sp.decayMs = refs.get(id::engD);
  sp.sustain = refs.get(id::engS);
  sp.releaseMs = refs.get(id::engR);
  engine.sampler().setPitch(refs.get(id::engPitch));

  const float openDb = refs.get(id::detOpen);
  const auto curve = static_cast<hit::dsp::VelocityCurve>(static_cast<int>(refs.get(id::velCurve)));
  const int velMin = static_cast<int>(refs.get(id::velMin)), velMax = static_cast<int>(refs.get(id::velMax));
  const int fixedNote = static_cast<int>(refs.get(id::midiFixedNote));
  const bool midiOn = refs.get(id::midiOn) > 0.5f && midiOutAvailable();
  const int channel = static_cast<int>(refs.get(id::midiCh));
  const float dry = refs.get(id::engMix) * 0.01f;
  const float level = hit::dsp::dbToLin(refs.get(id::engLevel));

  if (learnRequest.exchange(false)) { detector.startLearn(kLearnSeconds); learnActive.store(true); }

  // Mono sum for the detector, and the raw peak for the meter.
  float peak = 0.0f;
  if (inChannels >= 2) {
    const float* l = buffer.getReadPointer(0);
    const float* r = buffer.getReadPointer(1);
    for (int i = 0; i < n; ++i) { mono[static_cast<size_t>(i)] = 0.5f * (l[i] + r[i]); peak = juce::jmax(peak, std::fabs(mono[static_cast<size_t>(i)])); }
  } else if (inChannels == 1) {
    const float* l = buffer.getReadPointer(0);
    for (int i = 0; i < n; ++i) { mono[static_cast<size_t>(i)] = l[i]; peak = juce::jmax(peak, std::fabs(l[i])); }
  } else {
    std::fill(mono.begin(), mono.begin() + n, 0.0f);
  }

  hit::dsp::Hit hits[kMaxHitsPerBlock];
  int closeAt = -1;
  const int hitCount = detector.process(mono.data(), n, hits, kMaxHitsPerBlock, &closeAt);
  if (learnActive.load() && !detector.learning()) learnActive.store(false);

  // Walk the block in offset order: note-offs due before each hit, then the hit.
  events.clear();
  int cursor = 0;
  bool closeDone = closeAt < 0;
  const juce::SpinLock::ScopedTryLockType stepperHeld(stepperLock);
  for (int h = 0; h < hitCount; ++h) {
    const auto& hit = hits[h];
    if (!closeDone && closeAt <= hit.offset) {
      scheduler.advance(cursor, closeAt - cursor, events);
      cursor = closeAt;
      scheduler.onGateClose(closeAt, events);
      closeDone = true;
    }
    scheduler.advance(cursor, hit.offset - cursor, events);
    cursor = hit.offset;
    const int velocity = hit::dsp::VelocityMap::map(hit.peak, openDb, curve, velMin, velMax);
    int note = fixedNote;
    if (note < 0) {
      if (stepperHeld.isLocked()) {
        stepper.setRoot(static_cast<int>(refs.get(id::stepRoot)));
        stepper.setMode(static_cast<hit::dsp::StepMode>(static_cast<int>(refs.get(id::stepMode))));
        stepper.setIdleReset(static_cast<juce::uint64>(hit::dsp::msToSamples(refs.get(id::stepIdleReset), sampleRate)));
        note = stepper.next(sampleClock + static_cast<juce::uint64>(hit.offset));
      } else {
        note = static_cast<int>(refs.get(id::stepRoot));  // the list is being replaced: play the root
      }
    }
    scheduler.onHit(hit.offset, note, velocity, events);
    fifo.push({velocity, note, stepper.currentIndex()});
  }
  if (!closeDone) {
    scheduler.advance(cursor, closeAt - cursor, events);
    cursor = closeAt;
    scheduler.onGateClose(closeAt, events);
  }
  scheduler.advance(cursor, n - cursor, events);

  // Dry path (delayed by the look-ahead) and the engine on top.
  for (int ch = 0; ch < outChannels; ++ch) {
    float* d = buffer.getWritePointer(ch);
    if (ch < inChannels) {
      auto& line = dryDelay[juce::jmin(ch, 1)];
      for (int i = 0; i < n; ++i) d[i] = line.process(d[i]) * dry;
    } else {
      juce::FloatVectorOperations::clear(d, n);
    }
  }
  {
    const juce::SpinLock::ScopedTryLockType sampleHeld(sampleLock);
    if (sampleHeld.isLocked() || engine.sampler().getSample() == nullptr) engine.render(buffer, events, n, level);
  }

  if (midiOn) {
    for (const auto& e : events)
      midi.addEvent(e.on ? juce::MidiMessage::noteOn(channel, e.note, static_cast<juce::uint8>(e.velocity))
                         : juce::MidiMessage::noteOff(channel, e.note), e.offset);
  }

  fifo.inputPeak.store(peak);
  fifo.envelopeDb.store(detector.envelopeDb());
  fifo.gateOpen.store(detector.isOpen());
  fifo.stepIndex.store(stepper.currentIndex());
  sampleClock += static_cast<juce::uint64>(n);
}

void HitProcessor::processBlockBypassed(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) {
  midi.clear();
  events.clear();
  scheduler.allOff(0, events);
  if (refs.get(hit::param::id::midiOn) > 0.5f && midiOutAvailable())
    for (const auto& e : events) midi.addEvent(juce::MidiMessage::noteOff(static_cast<int>(refs.get(hit::param::id::midiCh)), e.note), 0);
  engine.reset();
  detector.reset();
  for (auto& d : dryDelay) d.reset();
  for (int ch = getTotalNumInputChannels(); ch < getTotalNumOutputChannels(); ++ch) buffer.clear(ch, 0, buffer.getNumSamples());
}

// ---------------------------------------------------------------- editor / info

#if defined(HIT_NO_PLUGIN_ENTRY)
juce::AudioProcessorEditor* HitProcessor::createEditor() { return nullptr; }
bool HitProcessor::hasEditor() const { return false; }
#else
juce::AudioProcessorEditor* HitProcessor::createEditor() { return new HitEditor(*this); }
bool HitProcessor::hasEditor() const { return true; }
#endif

const juce::String HitProcessor::getName() const { return "Hit"; }
bool HitProcessor::acceptsMidi() const { return false; }
bool HitProcessor::producesMidi() const { return true; }
bool HitProcessor::isMidiEffect() const { return false; }
double HitProcessor::getTailLengthSeconds() const { return 2.0; }

int HitProcessor::getNumPrograms() { return 1; }
int HitProcessor::getCurrentProgram() { return 0; }
void HitProcessor::setCurrentProgram(int) {}
const juce::String HitProcessor::getProgramName(int) { return {}; }
void HitProcessor::changeProgramName(int, const juce::String&) {}

// ---------------------------------------------------------------- state

void HitProcessor::getStateInformation(juce::MemoryBlock& destData) {
  auto state = apvts.copyState();
  hit::state::ensure(state);
  if (auto xml = state.createXml()) copyXmlToBinary(*xml, destData);
}

void HitProcessor::setStateInformation(const void* data, int sizeInBytes) {
  auto xml = getXmlFromBinary(data, sizeInBytes);
  if (xml == nullptr || !xml->hasTagName(apvts.state.getType())) return;
  auto tree = juce::ValueTree::fromXml(*xml);
  if (!tree.isValid()) return;
  hit::state::migrate(tree);
  apvts.replaceState(tree);
  attachToState();
  applyStateToEngine();
  presets.snapshot();
  triggerAsyncUpdate();
}

void HitProcessor::attachToState() {
  apvts.state.removeListener(this);
  apvts.state.addListener(this);
}

void HitProcessor::valueTreeRedirected(juce::ValueTree&) {
  // replaceState() swapped the tree under us: the listener follows the root object,
  // so re-read everything from the new tree.
  applyStateToEngine();
}

void HitProcessor::valueTreePropertyChanged(juce::ValueTree& tree, const juce::Identifier& property) {
  if (tree.getType() == hit::state::tag::sample && property == hit::state::prop::path) loadSampleFromState();
  else if (tree.getType() == hit::state::tag::stepper && property == hit::state::prop::offsets) applyOffsetsFromState();
}

void HitProcessor::applyStateToEngine() {
  loadSampleFromState();
  applyOffsetsFromState();
}

// ---------------------------------------------------------------- sample

void HitProcessor::setSamplePath(const juce::File& file) {
  auto s = apvts.state.getChildWithName(hit::state::tag::sample);
  s.setProperty(hit::state::prop::path, file.getFullPathName(), nullptr);
}

void HitProcessor::clearSample() { setSamplePath({}); }

void HitProcessor::loadSampleFromState() {
  auto node = apvts.state.getChildWithName(hit::state::tag::sample);
  const juce::String path = node.getProperty(hit::state::prop::path).toString();
  std::shared_ptr<hit::engine::SampleData> fresh;
  sampleLoadError.clear();
  if (path.isNotEmpty()) {
    const juce::File file(path);
    std::unique_ptr<juce::AudioFormatReader> reader(file.existsAsFile() ? formats.createReaderFor(file) : nullptr);
    if (reader == nullptr) {
      sampleLoadError = "Could not read " + file.getFileName();
    } else {
      fresh = std::make_shared<hit::engine::SampleData>();
      const int len = static_cast<int>(juce::jmin<juce::int64>(reader->lengthInSamples, static_cast<juce::int64>(reader->sampleRate * 20.0)));
      fresh->buffer.setSize(static_cast<int>(juce::jmax(1u, reader->numChannels)), len);
      reader->read(&fresh->buffer, 0, len, 0, true, true);
      fresh->sourceSampleRate = reader->sampleRate;
      fresh->name = file.getFileName();
    }
  }
  node.setProperty(hit::state::prop::name, fresh ? fresh->name : juce::String(), nullptr);
  std::shared_ptr<hit::engine::SampleData> old;
  {
    const juce::SpinLock::ScopedLockType held(sampleLock);
    old = std::move(currentSample);
    currentSample = fresh;
    engine.sampler().setSample(currentSample.get());  // stops every voice: nothing reads `old` after this
  }
  old.reset();  // freed here, on the message thread
}

// ---------------------------------------------------------------- stepper

void HitProcessor::setOffsets(const juce::String& text) {
  const auto parsed = hit::dsp::Stepper::parse(text.toStdString());
  apvts.state.getChildWithName(hit::state::tag::stepper)
      .setProperty(hit::state::prop::offsets, juce::String(hit::dsp::Stepper::format(parsed)), nullptr);
}

void HitProcessor::applyOffsetsFromState() {
  const auto parsed = hit::dsp::Stepper::parse(hit::state::offsets(apvts.state).toStdString());
  const juce::SpinLock::ScopedLockType held(stepperLock);
  stepper.setSequence(parsed.data(), static_cast<int>(parsed.size()));
}

// ---------------------------------------------------------------- learn

void HitProcessor::startLearn() {
  learnRequest.store(true);
  learnActive.store(true);
  startTimer(100);
}

void HitProcessor::timerCallback() {
  if (learnRequest.load() || detector.learning()) return;  // still running
  stopTimer();
  learnActive.store(false);
  const int count = detector.learnPeakCount();
  if (count == 0) return;
  std::vector<float> peaks(static_cast<size_t>(count));
  for (int i = 0; i < count; ++i) peaks[static_cast<size_t>(i)] = detector.learnPeak(i);
  const auto t = hit::dsp::Detector::suggest(peaks.data(), count);
  auto set = [this](const char* id, float value) {
    auto* p = apvts.getParameter(id);
    p->beginChangeGesture();
    p->setValueNotifyingHost(p->convertTo0to1(value));
    p->endChangeGesture();
  };
  set(hit::param::id::detOpen, t.openDb);
  set(hit::param::id::detClose, t.closeDb);
}

// ---------------------------------------------------------------- latency

void HitProcessor::parameterChanged(const juce::String&, float) { triggerAsyncUpdate(); }
void HitProcessor::handleAsyncUpdate() { updateLatency(); }

void HitProcessor::updateLatency() {
  const int latency = hit::dsp::msToSamples(refs.get(hit::param::id::detLookahead), sampleRate);
  if (latency != currentLatency) {
    currentLatency = latency;
    setLatencySamples(latency);
  }
}

#if !defined(HIT_NO_PLUGIN_ENTRY)
juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new HitProcessor(); }
#endif
