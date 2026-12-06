; tsfn_release_exactly_once
; StreamHandle::ReleaseTsfn guards napi_release_threadsafe_function with an atomic exchange
; on tsfn_released. Three owners may attempt it in any order (reader end, close(), last JS
; reference). Starting from a clear flag exactly one attempt releases; starting from a set
; flag (Node already finalized the function) none does.
;
; Models (pinned in verify/smt/model_pins.json):
;   native/addon.cc::struct StreamHandle
;   native/addon.cc::ReadStream
;   native/addon.cc::FinalizeTsfn
;   native/addon.cc::FinalizeJsRef
;   native/addon.cc::CloseStream
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const flag0 Bool)
(define-fun rel1 () Bool (not flag0))
(define-fun flag1 () Bool true)
(define-fun rel2 () Bool (not flag1))
(define-fun flag2 () Bool true)
(define-fun rel3 () Bool (not flag2))
(define-fun releases () Int (+ (ite rel1 1 0) (ite rel2 1 0) (ite rel3 1 0)))
(assert (not (= releases (ite flag0 0 1))))
(check-sat)
