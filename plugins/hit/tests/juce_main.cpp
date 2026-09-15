#include <catch2/catch_session.hpp>
#include <juce_events/juce_events.h>

// The JUCE runtime (message manager, leak detector ordering) wraps the whole run,
// so every object a test makes is gone before it is.
int main(int argc, char* argv[]) {
  juce::ScopedJuceInitialiser_GUI juceRuntime;
  return Catch::Session().run(argc, argv);
}
