; envelope_exactly_one
; envelopeShapeValid accepts a native reply exactly when it carries one of result and error:
; never both, never neither.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::envelopeShapeValid
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const has_result Bool)
(declare-const has_error Bool)
(define-fun valid () Bool (distinct has_result has_error))
(assert (not (= valid (or (and has_result (not has_error)) (and (not has_result) has_error)))))
(check-sat)
