; ott_redeem_ok_requires_all_guards
; redeemDecision answers ok exactly when the token is well formed, matched a stored digest,
; is unused, and has not expired.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::redeemDecision
;   src/auth.ts::redeemOneTimeToken
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(define-fun decision ((wf Bool) (matched Bool) (used Bool) (now Int) (exp Int)) Int
  (ite (or (not wf) (not matched)) 1 (ite used 2 (ite (> now exp) 3 0))))
; 0 = ok, 1 = invalid, 2 = replay, 3 = expired
(declare-const wf Bool)
(declare-const matched Bool)
(declare-const used Bool)
(declare-const now Int)
(declare-const exp Int)
(assert (not (= (= (decision wf matched used now exp) 0) (and wf matched (not used) (<= now exp)))))
(check-sat)
