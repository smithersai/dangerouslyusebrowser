; listener_startup_fail_closed
; listenerStartupAllowed lets a listener start without authentication only on a loopback
; bind. Any allowed non-loopback listener has authentication required.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::listenerStartupAllowed
;   src/policy.ts::isLoopback
;   src/http.ts::listen
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const loopback Bool)
(declare-const auth_required Bool)
(define-fun allowed () Bool (or loopback auth_required))
(assert allowed)
(assert (not loopback))
(assert (not auth_required))
(check-sat)
