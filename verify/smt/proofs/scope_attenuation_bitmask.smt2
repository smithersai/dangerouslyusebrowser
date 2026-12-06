; scope_attenuation_bitmask
; attenuateScopes over the 8 scopes as a bit set (bit i = ALL_SCOPES[i]). A non-trusted
; token never carries a PRIVILEGED_SCOPES bit; the result is never empty; it contains only
; requested scopes or the mcp:read fallback; and a trusted token keeps every requested scope.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::attenuateScopes
;   src/policy.ts::const PRIVILEGED_SCOPES
;   src/policy.ts::const ALL_SCOPES
;
; Expected: unsat (no counterexample exists)
(set-logic QF_BV)
(declare-const req (_ BitVec 8))
(declare-const trusted Bool)
(define-fun priv () (_ BitVec 8) #xec)
(define-fun kept () (_ BitVec 8) (ite trusted req (bvand req (bvnot priv))))
(define-fun eff () (_ BitVec 8) (ite (= kept #x00) #x01 kept))
(assert (not (and (=> (not trusted) (= (bvand eff priv) #x00))
     (distinct eff #x00)
     (= (bvand eff (bvnot (bvor req #x01))) #x00)
     (=> trusted (= (bvand req (bvnot eff)) #x00)))))
(check-sat)
