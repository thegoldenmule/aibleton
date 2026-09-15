#pragma once

#include <algorithm>
#include <array>
#include <cstdint>
#include <string>
#include <vector>

namespace hit::dsp {

enum class StepMode { Up = 0, Down, Random, AsWritten };

// Picks the note for each hit from a root and a list of semitone offsets.
// Up/Down walk the offsets sorted; AsWritten walks them in the listed order;
// Random draws one. After `idleReset` samples without a hit the walk restarts.
class Stepper {
public:
  static constexpr int kMaxSteps = 64;

  void setSequence(const int* semitones, int count) {
    n = std::clamp(count, 0, kMaxSteps);
    for (int i = 0; i < n; ++i) written[static_cast<size_t>(i)] = semitones[i];
    std::copy(written.begin(), written.begin() + n, sorted.begin());
    std::sort(sorted.begin(), sorted.begin() + n);
    if (index >= n) index = 0;
  }
  void setRoot(int midiNote) { root = midiNote; }
  void setMode(StepMode m) { mode = m; }
  void setIdleReset(uint64_t samples) { idleReset = samples; }
  void seed(uint32_t s) { rng = s; }

  int size() const { return n; }
  int currentIndex() const { return index; }
  void resetPosition() { index = 0; }

  // The note for a hit at absolute sample `now`; advances the walk.
  int next(uint64_t now) {
    if (idleReset > 0 && hadHit && now > lastHit && now - lastHit > idleReset) index = 0;
    lastHit = now;
    hadHit = true;
    if (n == 0) return clampNote(root);
    int offset = 0;
    switch (mode) {
      case StepMode::Up: offset = sorted[static_cast<size_t>(index)]; break;
      case StepMode::Down: offset = sorted[static_cast<size_t>(n - 1 - index)]; break;
      case StepMode::AsWritten: offset = written[static_cast<size_t>(index)]; break;
      case StepMode::Random: {
        rng = rng * 1664525u + 1013904223u;
        index = static_cast<int>((rng >> 8) % static_cast<uint32_t>(n));
        offset = written[static_cast<size_t>(index)];
        return clampNote(root + offset);
      }
    }
    index = (index + 1) % n;
    return clampNote(root + offset);
  }

  // "0 0 7 12" -> {0, 0, 7, 12}; commas and stray text are skipped.
  static std::vector<int> parse(const std::string& text) {
    std::vector<int> out;
    std::string token;
    auto flush = [&] {
      if (!token.empty()) {
        try { out.push_back(std::clamp(std::stoi(token), -48, 48)); } catch (...) {}
        token.clear();
      }
    };
    for (const char c : text) {
      if ((c >= '0' && c <= '9') || (c == '-' && token.empty())) token += c;
      else flush();
      if (out.size() >= static_cast<size_t>(kMaxSteps)) break;
    }
    flush();
    return out;
  }

  static std::string format(const std::vector<int>& offsets) {
    std::string s;
    for (size_t i = 0; i < offsets.size(); ++i) {
      if (i) s += ' ';
      s += std::to_string(offsets[i]);
    }
    return s;
  }

private:
  static int clampNote(int note) { return std::clamp(note, 0, 127); }

  std::array<int, kMaxSteps> written{}, sorted{};
  int n = 0;
  int root = 36;
  StepMode mode = StepMode::Up;
  int index = 0;
  uint64_t idleReset = 0;
  uint64_t lastHit = 0;
  bool hadHit = false;
  uint32_t rng = 12345u;
};

} // namespace hit::dsp
