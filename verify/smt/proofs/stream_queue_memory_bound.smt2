; stream_queue_memory_bound
; The reader thread blocks once kStreamQueueDepth frames are queued for the JS thread, and
; each frame is at most kMaxMessage bytes, so queued stream payload never exceeds 256 MiB.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::const kStreamQueueDepth
;   native/dub_limits.h::const kMaxMessage
;   native/addon.cc::ReadStream
;   native/addon.cc::Subscribe
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const queued Int)
(declare-const frame Int)
(assert (>= queued 0))
(assert (<= queued 16))
(assert (>= frame 1))
(assert (<= frame 16777216))
(assert (not (<= (* queued frame) 268435456)))
(check-sat)
