; mint_role_trust_matrix
; mintDecision resolves trust from the explicit option or defaultTrustForRole and rejects a
; trusted viewer or contributor. Whenever the role/trust check passes, a viewer or contributor
; is untrusted, and only maintainer and sandbox are trusted by default.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::mintDecision
;   src/policy.ts::defaultTrustForRole
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
; role: 0 maintainer, 1 contributor, 2 sandbox, 3 agent, 4 viewer
; arg: 0 omitted, 1 trusted, 2 untrusted
(declare-const role Int)
(declare-const arg Int)
(define-fun default_trusted () Bool (or (= role 0) (= role 2)))
(define-fun resolved_trusted () Bool (ite (= arg 0) default_trusted (= arg 1)))
(define-fun conflict () Bool (and resolved_trusted (or (= role 4) (= role 1))))
(assert (>= role 0))
(assert (<= role 4))
(assert (>= arg 0))
(assert (<= arg 2))
(assert (not conflict))
(assert (not (and (=> (or (= role 1) (= role 4)) (not resolved_trusted))
     (=> (and (= arg 0) resolved_trusted) (or (= role 0) (= role 2))))))
(check-sat)
