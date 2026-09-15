#include <catch2/catch_test_macros.hpp>

#include <vector>

#include "midi/NoteScheduler.h"

using hit::midi::EventList;
using hit::midi::NoteEvent;
using hit::midi::NoteOffMode;
using hit::midi::NoteScheduler;

namespace {
struct Abs { int sample; bool on; int note; };
// Walks blocks of `block` samples with hits at absolute positions, returning absolute events.
std::vector<Abs> play(NoteScheduler& s, const std::vector<std::pair<int, int>>& hits, int total, int block, int gateCloseAt = -1) {
  std::vector<Abs> out;
  size_t h = 0;
  for (int pos = 0; pos < total; pos += block) {
    const int n = std::min(block, total - pos);
    EventList ev;
    int cursor = 0;
    while (h < hits.size() && hits[h].first < pos + n) {
      const int off = hits[h].first - pos;
      s.advance(cursor, off - cursor, ev);
      cursor = off;
      s.onHit(off, hits[h].second, 100, ev);
      ++h;
    }
    if (gateCloseAt >= pos && gateCloseAt < pos + n) {
      const int off = gateCloseAt - pos;
      s.advance(cursor, off - cursor, ev);
      cursor = off;
      s.onGateClose(off, ev);
    }
    s.advance(cursor, n - cursor, ev);
    for (const auto& e : ev) out.push_back({pos + e.offset, e.on, e.note});
  }
  return out;
}
} // namespace

TEST_CASE("fixed length ends a note exactly length samples later across blocks", "[scheduler]") {
  NoteScheduler s;
  s.setMode(NoteOffMode::Fixed);
  s.setLength(150);
  for (const int block : {1, 64, 1000}) {
    s.reset();
    const auto ev = play(s, {{40, 36}}, 1000, block);
    REQUIRE(ev.size() == 2);
    CHECK(ev[0].sample == 40); CHECK(ev[0].on); CHECK(ev[0].note == 36);
    CHECK(ev[1].sample == 190); CHECK_FALSE(ev[1].on); CHECK(ev[1].note == 36);
  }
}

TEST_CASE("the same note fired again ends the running one first", "[scheduler]") {
  NoteScheduler s;
  s.setMode(NoteOffMode::Fixed);
  s.setLength(500);
  const auto ev = play(s, {{10, 36}, {100, 36}}, 1000, 64);
  REQUIRE(ev.size() == 4);
  CHECK((ev[1].sample == 100 && !ev[1].on));
  CHECK((ev[2].sample == 100 && ev[2].on));
  CHECK((ev[3].sample == 600 && !ev[3].on));
}

TEST_CASE("until-next holds a note until the next hit", "[scheduler]") {
  NoteScheduler s;
  s.setMode(NoteOffMode::UntilNext);
  const auto ev = play(s, {{10, 36}, {300, 43}}, 2000, 128);
  REQUIRE(ev.size() == 3);
  CHECK((ev[0].sample == 10 && ev[0].on && ev[0].note == 36));
  CHECK((ev[1].sample == 300 && !ev[1].on && ev[1].note == 36));
  CHECK((ev[2].sample == 300 && ev[2].on && ev[2].note == 43));
  CHECK(s.pendingNotes() == 1);
}

TEST_CASE("gate close ends the note, with the cap as a safety net", "[scheduler]") {
  NoteScheduler s;
  s.setMode(NoteOffMode::GateClose);
  s.setCap(800);
  const auto closed = play(s, {{10, 36}}, 2000, 64, 250);
  REQUIRE(closed.size() == 2);
  CHECK((closed[1].sample == 250 && !closed[1].on));

  s.reset();
  const auto capped = play(s, {{10, 36}}, 2000, 64);
  REQUIRE(capped.size() == 2);
  CHECK(capped[1].sample == 810);
}

TEST_CASE("all-off flushes everything at the given offset", "[scheduler]") {
  NoteScheduler s;
  s.setMode(NoteOffMode::Fixed);
  s.setLength(10000);
  EventList ev;
  s.onHit(0, 36, 100, ev);
  s.onHit(5, 40, 100, ev);
  ev.clear();
  s.allOff(7, ev);
  REQUIRE(ev.size() == 2);
  CHECK((ev[0].offset == 7 && !ev[0].on && ev[0].note == 36));
  CHECK((ev[1].offset == 7 && !ev[1].on && ev[1].note == 40));
  CHECK(s.pendingNotes() == 0);
}
