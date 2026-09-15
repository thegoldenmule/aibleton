#include "PluginProcessor.h"

HitProcessor::HitProcessor()
    : AudioProcessor(BusesProperties()
                         .withInput("Input", juce::AudioChannelSet::stereo(), true)
                         .withOutput("Output", juce::AudioChannelSet::stereo(), true)) {}

void HitProcessor::prepareToPlay(double, int) {}
void HitProcessor::releaseResources() {}

bool HitProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
  const auto& out = layouts.getMainOutputChannelSet();
  if (out != juce::AudioChannelSet::mono() && out != juce::AudioChannelSet::stereo()) return false;
  return layouts.getMainInputChannelSet() == out;
}

void HitProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) {
  juce::ScopedNoDenormals noDenormals;
  midi.clear();
  for (int ch = getTotalNumInputChannels(); ch < getTotalNumOutputChannels(); ++ch)
    buffer.clear(ch, 0, buffer.getNumSamples());
}

juce::AudioProcessorEditor* HitProcessor::createEditor() { return nullptr; }
bool HitProcessor::hasEditor() const { return false; }

const juce::String HitProcessor::getName() const { return JucePlugin_Name; }
bool HitProcessor::acceptsMidi() const { return false; }
bool HitProcessor::producesMidi() const { return true; }
bool HitProcessor::isMidiEffect() const { return false; }
double HitProcessor::getTailLengthSeconds() const { return 0.0; }

int HitProcessor::getNumPrograms() { return 1; }
int HitProcessor::getCurrentProgram() { return 0; }
void HitProcessor::setCurrentProgram(int) {}
const juce::String HitProcessor::getProgramName(int) { return {}; }
void HitProcessor::changeProgramName(int, const juce::String&) {}

void HitProcessor::getStateInformation(juce::MemoryBlock&) {}
void HitProcessor::setStateInformation(const void*, int) {}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new HitProcessor(); }
