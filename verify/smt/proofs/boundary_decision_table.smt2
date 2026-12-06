; boundary_decision_table
; boundaryDecision answers ok exactly when the Host header is present and allowed and any
; Origin header parsed to an allowed http(s) host. A bad Host is reported before a bad Origin.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::boundaryDecision
;   src/http.ts::parseOriginHost
;   src/http.ts::buildAllowedHosts
;   src/http.ts::listen
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const host_present Bool)
(declare-const host_allowed Bool)
(declare-const origin_present Bool)
(declare-const origin_parsed Bool)
(declare-const origin_allowed Bool)
; 0 = ok, 1 = host_denied, 2 = origin_denied
(define-fun decision () Int
  (ite (or (not host_present) (not host_allowed)) 1
    (ite (and origin_present (or (not origin_parsed) (not origin_allowed))) 2 0)))
(assert (not (and (= (= decision 0) (and host_present host_allowed (=> origin_present (and origin_parsed origin_allowed))))
     (=> (not (and host_present host_allowed)) (= decision 1)))))
(check-sat)
