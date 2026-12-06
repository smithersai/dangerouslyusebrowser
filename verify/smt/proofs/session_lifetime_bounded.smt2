; session_lifetime_bounded
; With ttlMs and sessionTtlMs accepted by mintDecision, a token minted at t0, redeemed with
; answer ok at t1, and whose session sessionAccepts at t2 satisfies
; t2 - t0 <= 15 min + 24 h. No bearer derived from a one-time token outlives that window.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::mintDecision
;   src/policy.ts::redeemDecision
;   src/policy.ts::sessionAccepts
;   src/policy.ts::const MAX_OTT_TTL_MS
;   src/policy.ts::const MAX_SESSION_TTL_MS
;   src/policy.ts::const MIN_TTL_MS
;   src/auth.ts::mintOneTimeToken
;   src/auth.ts::redeemOneTimeToken
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const t0 Int)
(declare-const t1 Int)
(declare-const t2 Int)
(declare-const ttl Int)
(declare-const sttl Int)
(assert (>= ttl 1000))
(assert (<= ttl 900000))
(assert (>= sttl 1000))
(assert (<= sttl 86400000))
(assert (<= t1 (+ t0 ttl)))
(assert (<= t2 (+ t1 sttl)))
(assert (not (<= (- t2 t0) 87300000)))
(check-sat)
