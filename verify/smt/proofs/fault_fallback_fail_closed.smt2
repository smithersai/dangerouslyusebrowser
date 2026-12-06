; fault_fallback_fail_closed
; faultFallback decides the reply when a callback handler throws or times out. A dialog
; fault always denies (Chromium defaults a missing accept to true, so the reply must say
; accept:false), an exposed-function fault always errors, failOpen:false always blocks a
; network callback, and tightening failOpen to false never makes any fallback more permissive.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::faultFallback
;   src/triggers.ts::faultReply
;   src/triggers.ts::dispatchDirectCallback
;   src/triggers.ts::handleCallbackMessage
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
; kind: 0 net.request, 1 net.response, 2 dialog, 3 ws.message, 4 page.exposed
; fail_open: 0 false, 1 true, 2 undefined
; fallback: 0 block, 1 continue, 2 dialog_deny, 3 exposed_error
(define-fun fallback ((kind Int) (fail_open Int)) Int
  (ite (= kind 2) 2 (ite (= kind 4) 3 (ite (= kind 3) 1 (ite (= fail_open 0) 0 1)))))
(define-fun permissive ((f Int)) Int (ite (= f 1) 1 0))
(declare-const kind Int)
(declare-const fail_open Int)
(assert (>= kind 0))
(assert (<= kind 4))
(assert (>= fail_open 0))
(assert (<= fail_open 2))
(assert (not (and (=> (= kind 2) (= (fallback kind fail_open) 2))
     (=> (= kind 4) (= (fallback kind fail_open) 3))
     (=> (<= kind 1) (= (fallback kind 0) 0))
     (<= (permissive (fallback kind 0)) (permissive (fallback kind fail_open)))
     (=> (= (fallback kind fail_open) 1) (or (= kind 3) (and (<= kind 1) (distinct fail_open 0)))))))
(check-sat)
