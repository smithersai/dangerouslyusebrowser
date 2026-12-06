; read_string_buffer_no_wrap
; ReadString rejects JavaScript strings longer than kMaxMessage before resizing its buffer
; to FrameBufferSize(size), so the resize cannot wrap a 32-bit size_t.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/addon.cc::ReadString
;   native/dub_limits.h::FrameBufferSize
;   native/dub_limits.h::const kMaxMessage
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const size (_ BitVec 32))
(assert (bvule size #x01000000))
(assert (not (and (bvugt (bvadd size #x00000001) size) (bvule (bvadd size #x00000001) #x01000001))))
(check-sat)
