; frame_length_prefix_roundtrip
; ConnectAndExchange narrows a validated request_size (size_t, 64 bits) to the 32-bit wire
; length prefix. For every valid length the narrowing is lossless.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub.cc::ConnectAndExchange
;   native/dub_limits.h::FrameLengthValid
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const len (_ BitVec 64))
(assert (bvuge len #x0000000000000001))
(assert (bvule len #x0000000001000000))
(assert (not (= ((_ zero_extend 32) ((_ extract 31 0) len)) len)))
(check-sat)
