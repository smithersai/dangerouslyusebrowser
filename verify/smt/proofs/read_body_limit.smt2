; read_body_limit
; readBody adds each chunk length to a running total and throws as soon as the total
; exceeds maxBytes, before buffering the chunk. If it did not throw, the bytes buffered so far
; never exceed the limit.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/http.ts::readBody
;
; Expected: unsat (no counterexample exists)
(set-logic ALL)
(declare-const buffered0 Int)
(declare-const chunk Int)
(declare-const max_bytes Int)
(define-fun length1 () Int (+ buffered0 chunk))
(define-fun threw () Bool (> length1 max_bytes))
(define-fun buffered1 () Int (ite threw buffered0 length1))
(assert (>= buffered0 0))
(assert (<= buffered0 max_bytes))
(assert (>= chunk 0))
(assert (>= max_bytes 0))
(assert (not (and (<= buffered1 max_bytes) (=> (not threw) (= buffered1 (+ buffered0 chunk))))))
(check-sat)
