#ifndef DUB_LIMITS_H
#define DUB_LIMITS_H
#include <cmath>
#include <cstddef>

/* Pure bounds shared by dub.cc and addon.cc. Each function is modeled in
   verify/smt/run_smt_suite.py and pinned in verify/smt/model_pins.json, so an
   edit here fails CI until the SMT model is re-reviewed. Mirrored by
   MAX_FRAME_BYTES / MAX_TIMEOUT_MS in src/policy.ts. */
namespace dub_limits {
constexpr size_t kMaxMessage = 16 * 1024 * 1024;
constexpr unsigned kMaxTimeoutMs = 300000;
/* Frames the reader thread may queue for the JS thread before it blocks. Bounds
   stream memory at kStreamQueueDepth * kMaxMessage instead of growing without limit. */
constexpr size_t kStreamQueueDepth = 16;

/* A framed message body is 1 byte to 16 MiB. */
constexpr bool FrameLengthValid(size_t length) {
  return length >= 1 && length <= kMaxMessage;
}

/* Bytes to allocate for a frame body plus its NUL terminator. Requires FrameLengthValid. */
constexpr size_t FrameBufferSize(size_t length) {
  return length + 1;
}

constexpr bool TimeoutValid(unsigned timeout_ms) {
  return timeout_ms >= 1 && timeout_ms <= kMaxTimeoutMs;
}

/* A JavaScript number is a usable timeout only when it is a whole number of
   milliseconds in range, so the cast to unsigned is exact. */
inline bool TimeoutNumberValid(double timeout_ms) {
  return std::isfinite(timeout_ms) && timeout_ms >= 1 && timeout_ms <= kMaxTimeoutMs &&
         std::floor(timeout_ms) == timeout_ms;
}

/* poll(2) takes an int. Remaining time is positive here; clamp it to the
   largest timeout so the narrowing cast can never truncate. */
constexpr int PollTimeoutMs(long long remaining_ms) {
  return remaining_ms > static_cast<long long>(kMaxTimeoutMs) ? static_cast<int>(kMaxTimeoutMs)
                                                              : static_cast<int>(remaining_ms);
}

/* Bytes left after a transfer of `moved` bytes. Requires moved <= remaining. */
constexpr size_t RemainingAfter(size_t remaining, size_t moved) {
  return remaining - moved;
}
}  // namespace dub_limits
#endif
