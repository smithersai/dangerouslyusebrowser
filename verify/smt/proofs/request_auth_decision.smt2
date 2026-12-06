; request_auth_decision
; requestAuthDecision refuses a proxied request exactly when authentication is required and
; no principal authenticated.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::requestAuthDecision
;   src/http.ts::listen
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const auth_required Bool)
(declare-const present Bool)
(define-fun unauthorized () Bool (and auth_required (not present)))
(assert (not (and (=> auth_required (= (not unauthorized) present)) (=> (not auth_required) (not unauthorized)))))
(check-sat)
