; poll_timeout_fits_int (hypothesis consistency check)
; Wait passes the remaining milliseconds to poll(2), which takes an int. PollTimeoutMs clamps
; a positive 64-bit remainder to kMaxTimeoutMs, so the narrowed value is positive, at most
; 300000, and equal to the remainder whenever the remainder was in range.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::PollTimeoutMs
;   native/dub_limits.h::const kMaxTimeoutMs
;   native/dub.cc::Wait
;
; Expected: sat (the hypotheses are satisfiable)
(set-logic QF_BV)
(declare-const left (_ BitVec 64))
(define-fun clamped () (_ BitVec 32) (ite (bvsgt left #x00000000000493e0) #x000493e0 ((_ extract 31 0) left)))
(assert (bvsgt left #x0000000000000000))
(check-sat)
