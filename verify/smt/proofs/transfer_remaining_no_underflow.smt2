; transfer_remaining_no_underflow
; Transfer and StreamReadExact subtract the byte count recv/send returned (1..size) from the
; bytes still wanted via RemainingAfter. The subtraction never underflows, strictly shrinks the
; remainder (so the loops terminate), and conserves the total.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::RemainingAfter
;   native/dub.cc::Transfer
;   native/dub.cc::StreamReadExact
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const size (_ BitVec 64))
(declare-const n (_ BitVec 64))
(assert (bvuge n #x0000000000000001))
(assert (bvule n size))
(assert (not (and (bvult (bvsub size n) size) (= (bvadd (bvsub size n) n) size))))
(check-sat)
