; transfer_remaining_no_underflow (hypothesis consistency check)
; Transfer and StreamReadExact subtract the byte count recv/send returned (1..size) from the
; bytes still wanted via RemainingAfter. The subtraction never underflows, strictly shrinks the
; remainder (so the loops terminate), and conserves the total.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::RemainingAfter
;   native/dub.cc::Transfer
;   native/dub.cc::StreamReadExact
;
; Expected: sat (the hypotheses are satisfiable)
(set-logic QF_BV)
(declare-const size (_ BitVec 64))
(declare-const n (_ BitVec 64))
(assert (bvuge n #x0000000000000001))
(assert (bvule n size))
(check-sat)
