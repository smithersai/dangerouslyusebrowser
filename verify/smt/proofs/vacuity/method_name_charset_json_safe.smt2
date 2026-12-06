; method_name_charset_json_safe (hypothesis consistency check)
; nativeMethodNameValid admits only [a-z0-9_.] after a leading [a-z]. No admitted code point
; is a double quote, a backslash, a control character or non-ASCII, so a method name can be
; embedded in the JSON request without escaping.
;
; Models (pinned in verify/smt/model_pins.json):
;   src/policy.ts::nativeMethodNameValid
;   src/native.ts::call
;
; Expected: sat (the hypotheses are satisfiable)
(set-logic ALL)
(declare-const c Int)
(define-fun tail () Bool (or (and (<= 97 c) (<= c 122)) (and (<= 48 c) (<= c 57)) (= c 95) (= c 46)))
(assert tail)
(check-sat)
