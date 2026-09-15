#include <catch2/catch_test_macros.hpp>

TEST_CASE("the test target builds and runs", "[smoke]") { REQUIRE(1 + 1 == 2); }
