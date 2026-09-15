#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <atomic>

// What the audio thread tells the editor: a FIFO of hits and a few atomics
// for the meter. Drained by the editor's Timer, never the other way round.
struct HitFifo {
  struct Item {
    int velocity;
    int note;
    int step;
  };
  static constexpr int kSize = 64;

  void push(const Item& item) {
    int start, size;
    fifo.prepareToWrite(1, start, size, start, size);
    if (size > 0) items[static_cast<size_t>(start)] = item;
    fifo.finishedWrite(size);
  }

  // Returns the number read into `out` (at most `max`).
  int drain(Item* out, int max) {
    int start1, size1, start2, size2;
    fifo.prepareToRead(max, start1, size1, start2, size2);
    int n = 0;
    for (int i = 0; i < size1; ++i) out[n++] = items[static_cast<size_t>(start1 + i)];
    for (int i = 0; i < size2; ++i) out[n++] = items[static_cast<size_t>(start2 + i)];
    fifo.finishedRead(size1 + size2);
    return n;
  }

  std::atomic<float> inputPeak{0.0f};  // raw input, linear, max over the last block
  std::atomic<float> envelopeDb{-120.0f};
  std::atomic<bool> gateOpen{false};
  std::atomic<int> stepIndex{0};

private:
  juce::AbstractFifo fifo{kSize};
  std::array<Item, kSize> items{};
};
