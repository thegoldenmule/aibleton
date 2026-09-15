#include <catch2/catch_test_macros.hpp>

#include "dsp/Stepper.h"

using hit::dsp::StepMode;
using hit::dsp::Stepper;

namespace {
Stepper make(StepMode mode) {
  Stepper s;
  const int seq[] = {0, 7, 3, 12};
  s.setSequence(seq, 4);
  s.setRoot(36);
  s.setMode(mode);
  return s;
}
} // namespace

TEST_CASE("up and down walk the sorted offsets; as-written keeps the order", "[stepper]") {
  auto up = make(StepMode::Up);
  CHECK(up.next(0) == 36); CHECK(up.next(1) == 39); CHECK(up.next(2) == 43); CHECK(up.next(3) == 48); CHECK(up.next(4) == 36);
  auto down = make(StepMode::Down);
  CHECK(down.next(0) == 48); CHECK(down.next(1) == 43); CHECK(down.next(2) == 39); CHECK(down.next(3) == 36);
  auto written = make(StepMode::AsWritten);
  CHECK(written.next(0) == 36); CHECK(written.next(1) == 43); CHECK(written.next(2) == 39); CHECK(written.next(3) == 48);
}

TEST_CASE("random only ever picks listed offsets and is seedable", "[stepper]") {
  auto a = make(StepMode::Random), b = make(StepMode::Random);
  a.seed(7); b.seed(7);
  for (int i = 0; i < 50; ++i) {
    const int n = a.next(static_cast<uint64_t>(i));
    CHECK(n == b.next(static_cast<uint64_t>(i)));
    CHECK((n == 36 || n == 39 || n == 43 || n == 48));
  }
}

TEST_CASE("idle reset restarts the walk; an empty list plays the root", "[stepper]") {
  auto s = make(StepMode::Up);
  s.setIdleReset(1000);
  CHECK(s.next(0) == 36); CHECK(s.next(500) == 39);
  CHECK(s.next(2000) == 36);  // 1500 samples idle > 1000: back to the start
  CHECK(s.next(2500) == 39);

  Stepper empty;
  empty.setRoot(40);
  CHECK(empty.next(0) == 40);
  CHECK(empty.next(1) == 40);
}

TEST_CASE("changing the list keeps the position in range and clamps notes", "[stepper]") {
  auto s = make(StepMode::Up);
  s.next(0); s.next(1); s.next(2);  // index 3
  const int shorter[] = {0, 2};
  s.setSequence(shorter, 2);
  CHECK(s.currentIndex() == 0);
  s.setRoot(126);
  CHECK(s.next(3) == 126);
  CHECK(s.next(4) == 127);  // 128 clamps
}

TEST_CASE("offsets parse from loose text and format back", "[stepper]") {
  CHECK(Stepper::parse("0 0 7 12") == std::vector<int>{0, 0, 7, 12});
  CHECK(Stepper::parse("0, -5,12  x 3") == std::vector<int>{0, -5, 12, 3});
  CHECK(Stepper::parse("").empty());
  CHECK(Stepper::parse("99").front() == 48);  // clamped to four octaves
  CHECK(Stepper::format({0, -5, 12}) == "0 -5 12");
}
