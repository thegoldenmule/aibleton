#pragma once

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_audio_processors/juce_audio_processors.h>

#include <memory>
#include <vector>

#include "HitFifo.h"
#include "dsp/Delay.h"
#include "dsp/Detector.h"
#include "dsp/Stepper.h"
#include "engine/Engine.h"
#include "midi/NoteScheduler.h"
#include "state/Parameters.h"
#include "state/Presets.h"

// Hit: an audio trigger. Sits on a drum track, detects each hit, answers with a
// bass note from its own engine and (VST3 only) a MIDI note out.
class HitProcessor final : public juce::AudioProcessor,
                           private juce::ValueTree::Listener,
                           private juce::AudioProcessorValueTreeState::Listener,
                           private juce::AsyncUpdater,
                           private juce::Timer {
public:
  HitProcessor();
  ~HitProcessor() override;

  void prepareToPlay(double sampleRate, int samplesPerBlock) override;
  void releaseResources() override;
  void reset() override;
  bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
  void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
  void processBlockBypassed(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

  juce::AudioProcessorEditor* createEditor() override;
  bool hasEditor() const override;

  const juce::String getName() const override;
  bool acceptsMidi() const override;
  bool producesMidi() const override;
  bool isMidiEffect() const override;
  double getTailLengthSeconds() const override;

  int getNumPrograms() override;
  int getCurrentProgram() override;
  void setCurrentProgram(int index) override;
  const juce::String getProgramName(int index) override;
  void changeProgramName(int index, const juce::String& newName) override;

  void getStateInformation(juce::MemoryBlock& destData) override;
  void setStateInformation(const void* data, int sizeInBytes) override;

  // --- message-thread API for the editor and presets ---
  void setSamplePath(const juce::File& file);   // "" clears
  void clearSample();
  juce::String sampleError() const { return sampleLoadError; }
  void setOffsets(const juce::String& text);
  void startLearn();
  bool isLearning() const { return learnActive.load(); }
  bool midiOutAvailable() const { return wrapperType != wrapperType_AudioUnit; }

  // The whole state: parameters plus the SAMPLE / STEPPER / PRESET children (state/StateTree.h).
  juce::AudioProcessorValueTreeState apvts;
  // What the audio thread tells the editor.
  HitFifo fifo;
  // Factory and user presets (message thread).
  hit::presets::Manager presets;

private:
  // ValueTree::Listener
  void valueTreePropertyChanged(juce::ValueTree&, const juce::Identifier&) override;
  void valueTreeChildAdded(juce::ValueTree&, juce::ValueTree&) override {}
  void valueTreeChildRemoved(juce::ValueTree&, juce::ValueTree&, int) override {}
  void valueTreeChildOrderChanged(juce::ValueTree&, int, int) override {}
  void valueTreeParentChanged(juce::ValueTree&) override {}
  void valueTreeRedirected(juce::ValueTree&) override;
  // APVTS::Listener (look-ahead -> latency)
  void parameterChanged(const juce::String& id, float value) override;
  // AsyncUpdater (latency on the message thread)
  void handleAsyncUpdate() override;
  // Timer (learn completion)
  void timerCallback() override;

  void attachToState();
  void applyStateToEngine();
  void loadSampleFromState();
  void applyOffsetsFromState();
  void updateLatency();

  hit::param::Refs refs;

  // audio-thread state
  hit::dsp::Detector detector;
  hit::dsp::DetectorParams lastDetectorParams;
  hit::dsp::Stepper stepper;
  hit::midi::NoteScheduler scheduler;
  hit::midi::EventList events;
  hit::engine::Engine engine;
  hit::dsp::Delay dryDelay[2];
  std::vector<float> mono;
  double sampleRate = 48000.0;
  int maxBlock = 512;
  juce::uint64 sampleClock = 0;
  int currentLatency = 0;

  // shared with the message thread
  juce::SpinLock stepperLock;
  juce::SpinLock sampleLock;
  std::shared_ptr<hit::engine::SampleData> currentSample;
  juce::AudioFormatManager formats;
  juce::String sampleLoadError;
  std::atomic<bool> learnRequest{false};
  std::atomic<bool> learnActive{false};
  std::atomic<int> pendingLatency{0};

  JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(HitProcessor)
};
