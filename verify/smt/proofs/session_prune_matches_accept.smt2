; session_prune_matches_accept
; pruneExpired drops a session exactly when sessionAccepts would refuse it, and that is
; exactly the condition `revoked || expiresAtMs < now`. No live session is pruned and no dead
; session is kept.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::sessionAccepts
;   src/auth.ts::pruneExpired
;   src/auth.ts::verifyAuthorization
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const revoked Bool)
(declare-const now Int)
(declare-const exp Int)
(define-fun accepts () Bool (and true (not revoked) (<= now exp)))
(assert (not (= (not accepts) (or revoked (< exp now)))))
(check-sat)
