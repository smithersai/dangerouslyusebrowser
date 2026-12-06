; poll_timeout_fits_int
; Wait passes the remaining milliseconds to poll(2), which takes an int. PollTimeoutMs clamps
; a positive 64-bit remainder to kMaxTimeoutMs, so the narrowed value is positive, at most
; 300000, and equal to the remainder whenever the remainder was in range.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::PollTimeoutMs
;   native/dub_limits.h::const kMaxTimeoutMs
;   native/dub.cc::Wait
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const left (_ BitVec 64))
(define-fun clamped () (_ BitVec 32) (ite (bvsgt left #x00000000000493e0) #x000493e0 ((_ extract 31 0) left)))
(assert (bvsgt left #x0000000000000000))
(assert (not (and (bvsgt clamped #x00000000) (bvsle clamped #x000493e0)
     (=> (bvsle left #x00000000000493e0) (= ((_ sign_extend 32) clamped) left)))))
(check-sat)
