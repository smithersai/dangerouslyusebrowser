; untrusted_gate_batch
; untrustedGateDecision over a JSON-RPC batch of four messages. The request passes exactly
; when there is no principal, or the principal is trusted, or the path is the MCP endpoint and
; no message is a forbidden call. When it is blocked for a tool, the reported index is the
; first forbidden message.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::untrustedGateDecision
;   src/policy.ts::forbiddenToolCall
;   src/policy.ts::pathSegments
;   src/policy.ts::effectiveTrust
;   src/policy.ts::const UNTRUSTED_FORBIDDEN_TOOLS
;   src/policy.ts::const UNTRUSTED_FORBIDDEN_ARGUMENTS
;   src/http.ts::gateCalls
;   src/http.ts::checkUntrustedGate
;   src/http.ts::proxyMcpRequest
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const present Bool)
(declare-const trusted Bool)
(declare-const is_mcp Bool)
(declare-const f0 Bool)
(declare-const f1 Bool)
(declare-const f2 Bool)
(declare-const f3 Bool)
(define-fun first () Int (ite f0 0 (ite f1 1 (ite f2 2 (ite f3 3 (- 1))))))
; 0 = pass, 1 = route blocked, 2 = tool blocked
(define-fun decision () Int
  (ite (or (not present) trusted) 0 (ite (not is_mcp) 1 (ite (>= first 0) 2 0))))
(assert (not (and (= (= decision 0) (or (not present) trusted (and is_mcp (not f0) (not f1) (not f2) (not f3))))
     (=> (and present (not trusted) (not is_mcp)) (= decision 1))
     (=> (= decision 2) (and (>= first 0) (<= first 3)))
     (=> (and (= decision 2) (= first 2)) (and (not f0) (not f1) f2)))))
(check-sat)
