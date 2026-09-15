#pragma once

#include <algorithm>
#include <vector>

namespace hit::dsp {

// Integer-sample delay line for the dry path (look-ahead). Allocates only in prepare().
class Delay {
public:
  void prepare(int maxDelaySamples) {
    buffer.assign(static_cast<size_t>(std::max(1, maxDelaySamples + 1)), 0.0f);
    write = 0;
    setDelay(delay);
  }

  void setDelay(int samples) {
    delay = std::clamp(samples, 0, static_cast<int>(buffer.size()) - 1);
  }

  int getDelay() const { return delay; }

  void reset() { std::fill(buffer.begin(), buffer.end(), 0.0f); write = 0; }

  inline float process(float x) {
    if (delay == 0) return x;
    const int size = static_cast<int>(buffer.size());
    int read = write - delay;
    if (read < 0) read += size;
    const float y = buffer[static_cast<size_t>(read)];
    buffer[static_cast<size_t>(write)] = x;
    if (++write >= size) write = 0;
    return y;
  }

private:
  std::vector<float> buffer{0.0f};
  int write = 0;
  int delay = 0;
};

} // namespace hit::dsp
