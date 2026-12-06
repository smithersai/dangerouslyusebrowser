; timeout_number_cast_exact (hypothesis consistency check)
; TimeoutNumberValid accepts a JavaScript number only when it is a whole number of
; milliseconds in [1, 300000]. For every accepted value the cast to unsigned is exact, in
; range for TimeoutValid, and fits 32 bits.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::TimeoutNumberValid
;   native/dub_limits.h::TimeoutValid
;   native/dub_limits.h::const kMaxTimeoutMs
;   native/addon.cc::Request
;   native/addon.cc::Subscribe
;
; Expected: sat (the hypotheses are satisfiable)
(set-logic ALL)
(declare-const t Real)
(assert (>= t 1.0))
(assert (<= t 300000.0))
(assert (is_int t))
(check-sat)
