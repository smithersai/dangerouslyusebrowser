; ott_prune_never_removes_redeemable
; pruneExpired deletes a one-time-token record only when ottPrunable holds. Such a record is
; at least a minute past expiry, so redeemDecision could never again answer ok for it: pruning
; cannot turn a rejected token back into a redeemable one.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::ottPrunable
;   src/policy.ts::redeemDecision
;   src/policy.ts::const OTT_PRUNE_GRACE_MS
;   src/auth.ts::pruneExpired
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(define-fun decision ((wf Bool) (matched Bool) (used Bool) (now Int) (exp Int)) Int
  (ite (or (not wf) (not matched)) 1 (ite used 2 (ite (> now exp) 3 0))))
; 0 = ok, 1 = invalid, 2 = replay, 3 = expired
(declare-const used Bool)
(declare-const now Int)
(declare-const exp Int)
(define-fun prunable () Bool (< (+ exp 60000) now))
(assert prunable)
(assert (not (and (distinct (decision true true used now exp) 0) (> (- now exp) 60000))))
(check-sat)
