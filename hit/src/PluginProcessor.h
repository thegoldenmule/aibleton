#pragma once

#include <juce_audio_processors/juce_audio_processors.h>

#include "state/Parameters.h"

// Hit: an audio trigger. Sits on a drum track, detects each hit, answers with a
// bass note from its own engine and (VST3 only) a MIDI note out.
class HitProcessor final : public juce::AudioProcessor {
public:
  HitProcessor();
  ~HitProcessor() override = default;

  void prepareToPlay(double sampleRate, int samplesPerBlock) override;
  void releaseResources() override;
  bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
  void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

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

  // The whole state: parameters plus the SAMPLE / STEPPER / PRESET children (state/StateTree.h).
  juce::AudioProcessorValueTreeState apvts;

private:
  hit::param::Refs refs;

  JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(HitProcessor)
};
