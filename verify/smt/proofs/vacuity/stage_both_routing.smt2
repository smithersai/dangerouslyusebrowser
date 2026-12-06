; stage_both_routing (hypothesis consistency check)
; stageMatches routes a callback to a rule of the same kind, and a stage:'both' rule to both
; network stages. A 'both' rule matches net.request and net.response whatever its own kind,
; and never captures a non-network callback of another kind.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::stageMatches
;   src/triggers.ts::dispatchDirectCallback
;
; Expected: sat (the hypotheses are satisfiable)
(set-logic ALL)
; kind: 0 net.request, 1 net.response, 2 dialog, 3 ws.message, 4 page.exposed
(declare-const rule_kind Int)
(declare-const msg_kind Int)
(declare-const both Bool)
(define-fun matches () Bool (or (= rule_kind msg_kind) (and both (<= msg_kind 1))))
(assert (>= rule_kind 0))
(assert (<= rule_kind 4))
(assert (>= msg_kind 0))
(assert (<= msg_kind 4))
(check-sat)
