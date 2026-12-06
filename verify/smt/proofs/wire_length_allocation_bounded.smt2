; wire_length_allocation_bounded
; dub_stream_read and ConnectAndExchange read an attacker-controlled 32-bit length from the
; socket. Whatever its value, a buffer is allocated only when FrameLengthValid holds, and then
; its size is between 2 bytes and 16 MiB + 1.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub.cc::dub_stream_read
;   native/dub.cc::ConnectAndExchange
;   native/dub_limits.h::FrameLengthValid
;   native/dub_limits.h::FrameBufferSize
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const wire (_ BitVec 32))
(define-fun len () (_ BitVec 64) ((_ zero_extend 32) wire))
(define-fun valid () Bool (and (bvuge len #x0000000000000001) (bvule len #x0000000001000000)))
(define-fun alloc () (_ BitVec 64) (bvadd len #x0000000000000001))
(assert (not (=> valid (and (bvuge alloc #x0000000000000002) (bvule alloc #x0000000001000001)))))
(check-sat)
