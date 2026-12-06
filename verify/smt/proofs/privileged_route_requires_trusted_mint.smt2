; privileged_route_requires_trusted_mint
; privilegedAuthRouteDecision guards /auth/one-time-tokens and /auth/audit. With auth
; required it answers ok only for a present principal whose trust is exactly trusted and who
; holds auth:mint; a missing principal is unauthorized, anyone else is forbidden.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::privilegedAuthRouteDecision
;   src/policy.ts::effectiveTrust
;   src/http.ts::handleMintRoute
;   src/http.ts::handleAuthRoutes
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const auth_required Bool)
(declare-const present Bool)
(declare-const trusted Bool)
(declare-const has_mint Bool)
; 0 = ok, 1 = unauthorized, 2 = forbidden
(define-fun decision () Int
  (ite (not auth_required) 0 (ite (not present) 1 (ite (and trusted has_mint) 0 2))))
(assert (not (and (=> (and auth_required (= decision 0)) (and present trusted has_mint))
     (=> (= decision 2) present)
     (=> (= decision 1) (not present)))))
(check-sat)
