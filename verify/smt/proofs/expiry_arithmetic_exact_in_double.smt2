; expiry_arithmetic_exact_in_double
; Expiry times are computed as Date.now() + ttl in IEEE doubles. For any time value a Date
; can hold and any accepted ttl, the sum stays below 2^53, so the addition is exact and the
; comparisons in redeemDecision and sessionAccepts are comparisons of true integers.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::const MAX_OTT_TTL_MS
;   src/policy.ts::const MAX_SESSION_TTL_MS
;   src/auth.ts::mintOneTimeToken
;   src/auth.ts::redeemOneTimeToken
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const now Int)
(declare-const ttl Int)
(assert (>= now 0))
(assert (<= now 8640000000000000))
(assert (>= ttl 0))
(assert (<= ttl 86400000))
(assert (not (< (+ now ttl) 9007199254740992)))
(check-sat)
