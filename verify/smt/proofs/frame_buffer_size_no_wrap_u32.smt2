; frame_buffer_size_no_wrap_u32
; A frame length accepted by FrameLengthValid gives a FrameBufferSize (length + 1) that does
; not wrap even where size_t is 32 bits, and never exceeds 16 MiB + 1.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/dub_limits.h::FrameLengthValid
;   native/dub_limits.h::FrameBufferSize
;   native/dub_limits.h::const kMaxMessage
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const len (_ BitVec 32))
(assert (bvuge len #x00000001))
(assert (bvule len #x01000000))
(assert (not (and (bvugt (bvadd len #x00000001) len) (bvule (bvadd len #x00000001) #x01000001))))
(check-sat)
