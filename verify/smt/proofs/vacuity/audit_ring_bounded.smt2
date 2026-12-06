; audit_ring_bounded (hypothesis consistency check)
; TokenAuthority.record pushes one event and, if the ring now exceeds MAX_AUDIT_ENTRIES,
; splices the excess from the front. Starting within the bound, the ring ends within the bound
; and keeps the event just pushed.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/auth.ts::record
;   src/policy.ts::const MAX_AUDIT_ENTRIES
;
; Expected: sat (the hypotheses are satisfiable)
(set-logic ALL)
(declare-const len0 Int)
(define-fun len1 () Int (+ len0 1))
(define-fun removed () Int (ite (> len1 128) (- len1 128) 0))
(define-fun len2 () Int (- len1 removed))
(assert (>= len0 0))
(assert (<= len0 128))
(check-sat)
