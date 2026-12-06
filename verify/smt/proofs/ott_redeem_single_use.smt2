; ott_redeem_single_use
; redeemOneTimeToken sets used = true whenever redeemDecision answers ok or expired. For any
; stored token and any two attempts at any times, the second attempt after an ok or expired
; answer is a replay, so no token ever yields two sessions.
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
(declare-const used0 Bool)
(declare-const exp Int)
(declare-const now1 Int)
(declare-const now2 Int)
(define-fun d1 () Int (decision true true used0 now1 exp))
(define-fun used1 () Bool (or used0 (= d1 0) (= d1 3)))
(define-fun d2 () Int (decision true true used1 now2 exp))
(assert (not (and (not (and (= d1 0) (= d2 0))) (=> (or (= d1 0) (= d1 3)) (= d2 2)))))
(check-sat)
