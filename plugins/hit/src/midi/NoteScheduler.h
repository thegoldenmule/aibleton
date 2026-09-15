#pragma once

#include <algorithm>
#include <array>

namespace hit::midi {

struct NoteEvent {
  int offset;    // sample within the block
  bool on;
  int note;
  int velocity;  // 1..127 for on, 0 for off
};

enum class NoteOffMode { Fixed = 0, UntilNext, GateClose };

// A small, fixed-size list of events for one block. Never allocates.
class EventList {
public:
  static constexpr int kMax = 128;
  void clear() { n = 0; }
  void add(const NoteEvent& e) { if (n < kMax) items[static_cast<size_t>(n++)] = e; }
  int size() const { return n; }
  const NoteEvent& operator[](int i) const { return items[static_cast<size_t>(i)]; }
  const NoteEvent* begin() const { return items.data(); }
  const NoteEvent* end() const { return items.data() + n; }
private:
  std::array<NoteEvent, kMax> items{};
  int n = 0;
};

// Turns hits into note-on/off pairs with one of three note-off strategies:
// Fixed (off after a length), UntilNext (off when the next hit arrives),
// GateClose (off when the detector's gate closes, capped by a length).
// Pure and allocation-free; the caller walks a block in offset order:
// advance() up to each hit, onHit(), and advance() to the block's end.
class NoteScheduler {
public:
  static constexpr int kMaxPending = 16;

  void setMode(NoteOffMode m) { mode = m; }
  void setLength(int samples) { lengthSamples = std::max(1, samples); }
  void setCap(int samples) { capSamples = std::max(1, samples); }

  void reset() { pendingCount = 0; }

  // A hit at `offset`; emits the note-on and whatever note-offs the mode asks for.
  void onHit(int offset, int note, int velocity, EventList& out) {
    if (mode == NoteOffMode::UntilNext) {
      for (int i = 0; i < pendingCount; ++i) out.add({offset, false, pending[static_cast<size_t>(i)].note, 0});
      pendingCount = 0;
    } else {
      // The same note again: end the running one first, so nothing sticks.
      for (int i = 0; i < pendingCount; ++i) {
        if (pending[static_cast<size_t>(i)].note == note) {
          out.add({offset, false, note, 0});
          remove(i);
          break;
        }
      }
    }
    out.add({offset, true, note, std::clamp(velocity, 1, 127)});
    const int remaining = mode == NoteOffMode::Fixed ? lengthSamples : capSamples;
    if (pendingCount == kMaxPending) {  // full: end the oldest now
      out.add({offset, false, pending[0].note, 0});
      remove(0);
    }
    pending[static_cast<size_t>(pendingCount++)] = {note, remaining};
  }

  // The detector's gate closed at `offset`: in GateClose mode every note ends.
  void onGateClose(int offset, EventList& out) {
    if (mode != NoteOffMode::GateClose) return;
    for (int i = 0; i < pendingCount; ++i) out.add({offset, false, pending[static_cast<size_t>(i)].note, 0});
    pendingCount = 0;
  }

  // `n` samples pass starting at block offset `from`; note-offs that fall
  // inside are emitted at their exact offset.
  void advance(int from, int n, EventList& out) {
    for (int i = 0; i < pendingCount;) {
      auto& p = pending[static_cast<size_t>(i)];
      if (p.remaining < n) {
        out.add({from + p.remaining, false, p.note, 0});
        remove(i);
      } else {
        p.remaining -= n;
        ++i;
      }
    }
  }

  // Everything off, now (bypass, reset, transport stop).
  void allOff(int offset, EventList& out) {
    for (int i = 0; i < pendingCount; ++i) out.add({offset, false, pending[static_cast<size_t>(i)].note, 0});
    pendingCount = 0;
  }

  int pendingNotes() const { return pendingCount; }

private:
  struct Pending { int note; int remaining; };
  void remove(int i) {
    for (int k = i; k + 1 < pendingCount; ++k) pending[static_cast<size_t>(k)] = pending[static_cast<size_t>(k + 1)];
    --pendingCount;
  }

  NoteOffMode mode = NoteOffMode::Fixed;
  int lengthSamples = 4800;
  int capSamples = 96000;
  std::array<Pending, kMaxPending> pending{};
  int pendingCount = 0;
};

} // namespace hit::midi
