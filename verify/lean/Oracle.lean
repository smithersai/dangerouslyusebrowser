import DubVerify

/-!
# `dub_oracle`: executable Lean model for differential fuzzing

Reads one query per line on stdin and prints one answer per line. `verify/oracle/differential.mjs`
sends the same inputs to `src/policy.ts` and requires identical answers.

Strings travel as dot-separated Unicode code points (`-` is the empty string) so the wire format
has no escaping. Lists use `,` (and `;` for calls); `~` is the empty list; `_` is null/undefined.
-/

open DubVerify

namespace Oracle

def splitOn (sep : Char) : List Char → List (List Char)
  | [] => [[]]
  | c :: cs =>
    match splitOn sep cs with
    | [] => [[]]
    | seg :: rest => if c = sep then [] :: seg :: rest else (c :: seg) :: rest

def str (cs : List Char) : String := cs.foldl String.push ""

def chars (s : String) : List Char := s.foldr (fun c acc => c :: acc) []

def digit? (c : Char) : Option Nat :=
  if '0' ≤ c ∧ c ≤ '9' then some (c.toNat - '0'.toNat) else none

def parseNat? : List Char → Option Nat
  | [] => none
  | cs => cs.foldl (fun acc c => do
      let n ← acc
      let d ← digit? c
      pure (n * 10 + d)) (some 0)

def parseInt? : List Char → Option Int
  | '-' :: rest => (parseNat? rest).map (fun n => -(n : Int))
  | cs => (parseNat? cs).map (fun n => (n : Int))

def parseBool? (cs : List Char) : Option Bool :=
  match cs with
  | ['0'] => some false
  | ['1'] => some true
  | _ => none

/-- Dot-separated code points; `-` is the empty string. -/
def parseCodes? (cs : List Char) : Option (List Nat) :=
  if cs = ['-'] then some [] else (splitOn '.' cs).mapM parseNat?

def codesToString (codes : List Nat) : String :=
  codes.foldl (fun s n => s.push (Char.ofNat n)) ""

def codesToChars (codes : List Nat) : List Char := codes.map Char.ofNat

def stringToCodes (s : String) : List Nat := s.foldr (fun c acc => c.toNat :: acc) []

def renderCodes (codes : List Nat) : String :=
  match codes with
  | [] => "-"
  | _ => ".".intercalate (codes.map toString)

def parseString? (cs : List Char) : Option String := (parseCodes? cs).map codesToString

/-- `,`-separated strings; `~` is the empty list. -/
def parseStringList? (cs : List Char) : Option (List String) :=
  if cs = ['~'] then some [] else (splitOn ',' cs).mapM parseString?

def parseOptString? (cs : List Char) : Option (Option String) :=
  if cs = ['_'] then some none else (parseString? cs).map some

def lowerAscii (s : String) : String := s.foldl (fun acc c => acc.push c.toLower) ""

def bit (b : Bool) : String := if b then "1" else "0"

def roleOf : Nat → Option (Option Role)
  | 0 => some (some .maintainer)
  | 1 => some (some .contributor)
  | 2 => some (some .sandbox)
  | 3 => some (some .agent)
  | 4 => some (some .viewer)
  | 9 => some none
  | _ => none

def trustArgOf : Nat → Option TrustArg
  | 0 => some .omitted
  | 1 => some (.known .trusted)
  | 2 => some (.known .untrusted)
  | 9 => some .unknown
  | _ => none

def trustOf : Nat → Option Trust
  | 1 => some .trusted
  | 2 => some .untrusted
  | _ => none

def scopeOf : Nat → Option Scope
  | 0 => some .mcpRead
  | 1 => some .mcpWrite
  | 2 => some .mcpAdmin
  | 3 => some .authMint
  | 4 => some .cacheRead
  | 5 => some .cacheWrite
  | 6 => some .pluginManage
  | 7 => some .profileAttach
  | _ => none

def scopeIndex : Scope → Nat
  | .mcpRead => 0
  | .mcpWrite => 1
  | .mcpAdmin => 2
  | .authMint => 3
  | .cacheRead => 4
  | .cacheWrite => 5
  | .pluginManage => 6
  | .profileAttach => 7

def kindOf : Nat → Option CallbackKind
  | 0 => some .netRequest
  | 1 => some .netResponse
  | 2 => some .dialog
  | 3 => some .wsMessage
  | 4 => some .pageExposed
  | _ => none

def failOpenOf : Nat → Option FailOpen
  | 0 => some .no
  | 1 => some .yes
  | 2 => some .undefined
  | _ => none

def stageOf : Nat → Option RuleStage
  | 0 => some .request
  | 1 => some .response
  | 2 => some .both
  | 3 => some .unset
  | _ => none

def parseTtl? (cs : List Char) : Option (Option Int) :=
  if str cs = "nan" then some none else (parseInt? cs).map some

def mintName : MintDecision → String
  | .ok => "ok"
  | .badPrincipal => "bad_principal"
  | .badRole => "bad_role"
  | .badTrust => "bad_trust"
  | .roleTrustConflict => "role_trust_conflict"
  | .badTtl => "bad_ttl"
  | .badSessionTtl => "bad_session_ttl"
  | .badScope => "bad_scope"

def redeemName : RedeemDecision → String
  | .ok => "ok"
  | .invalid => "invalid"
  | .replay => "replay"
  | .expired => "expired"

def accessName : AccessDecision → String
  | .ok => "ok"
  | .unauthorized => "unauthorized"
  | .forbidden => "forbidden"

def boundaryName : BoundaryDecision → String
  | .ok => "ok"
  | .hostDenied => "host_denied"
  | .originDenied => "origin_denied"

def fallbackName : FaultFallback → String
  | .block => "block"
  | .continuePass => "continue"
  | .dialogDeny => "dialog_deny"
  | .exposedError => "exposed_error"

/-- One call: `method:name:keys`. -/
def parseCall? (cs : List Char) : Option GateCall :=
  match splitOn ':' cs with
  | [m, n, k] => do
    let method ← parseString? m
    let name ← parseOptString? n
    let keys ← parseStringList? k
    pure { method := method, name := name, argumentKeys := keys }
  | _ => none

def parseCalls? (cs : List Char) : Option (List GateCall) :=
  if cs = ['~'] then some [] else (splitOn ';' cs).mapM parseCall?

def answer (tokens : List (List Char)) : Option String :=
  match tokens.map str, tokens with
  | ["trust", _], [_, s] => do
    let trust ← parseString? s
    pure (match effectiveTrust trust with | .trusted => "trusted" | .untrusted => "untrusted")
  | ["mint", _, _, _, _, _, _], [_, n, r, t, ttl, sttl, k] => do
    let n ← parseNat? n
    let role ← roleOf (← parseNat? r)
    let trust ← trustArgOf (← parseNat? t)
    let ttl ← parseTtl? ttl
    let sttl ← parseTtl? sttl
    let known ← parseBool? k
    pure (mintName (mintDecision n role trust ttl sttl known))
  | ["scopes", _, _], [_, t, l] => do
    let trust ← trustOf (← parseNat? t)
    let requested ← (← parseCodes? l).mapM scopeOf
    pure (renderCodes ((attenuateScopes trust requested).map scopeIndex))
  | ["redeem", _, _, _, _, _], [_, w, m, u, now, exp] => do
    pure (redeemName (redeemDecision (← parseBool? w) (← parseBool? m) (← parseBool? u) (← parseInt? now) (← parseInt? exp)))
  | ["session", _, _, _, _], [_, m, r, now, exp] => do
    pure (bit (sessionAccepts (← parseBool? m) (← parseBool? r) (← parseInt? now) (← parseInt? exp)))
  | ["prune", _, _], [_, now, exp] => do
    pure (bit (ottPrunable (← parseInt? now) (← parseInt? exp)))
  | ["boundary", _, _, _, _], [_, a, h, op, oh] => do
    let allowed ← parseStringList? a
    let host ← parseOptString? h
    let host := match host with
      | none => none
      | some raw => if raw = "" then none else some (lowerAscii raw)
    let originPresent ← parseBool? op
    let originHost ← parseOptString? oh
    pure (boundaryName (boundaryDecision allowed host originPresent originHost))
  | ["authreq", _, _], [_, a, p] => do
    pure (accessName (requestAuthDecision (← parseBool? a) (← parseBool? p)))
  | ["privroute", _, _, _, _], [_, a, p, s, m] => do
    pure (accessName (privilegedAuthRouteDecision (← parseBool? a) (← parseBool? p) (← parseString? s) (← parseBool? m)))
  | ["gate", _, _, _, _], [_, p, s, path, calls] => do
    let present ← parseBool? p
    let trust ← parseString? s
    let path ← parseCodes? path
    let calls ← parseCalls? calls
    pure (match untrustedGateDecision present trust (codesToChars path) calls with
      | .pass => "pass"
      | .route => "route"
      | .tool index name => s!"tool {index} {renderCodes (stringToCodes name)}")
  | ["envelope", _, _], [_, a, b] => do
    pure (bit (envelopeShapeValid (← parseBool? a) (← parseBool? b)))
  | ["method", _], [_, s] => do
    pure (bit (nativeMethodNameValid (← parseCodes? s)))
  | ["timeout", _], [_, t] => do
    pure (bit (timeoutValid (← parseInt? t)))
  | ["frame", _], [_, n] => do
    let n ← parseInt? n
    pure (bit (if n < 0 then false else frameLengthValid n.toNat))
  | ["fault", _, _], [_, k, f] => do
    pure (fallbackName (faultFallback (← kindOf (← parseNat? k)) (← failOpenOf (← parseNat? f))))
  | ["stage", _, _, _], [_, ck, st, mk] => do
    pure (bit (stageMatches (← kindOf (← parseNat? ck)) (← stageOf (← parseNat? st)) (← kindOf (← parseNat? mk))))
  | _, _ => none

partial def loop (stdin : IO.FS.Stream) (stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then
    stdout.flush
  else
    let cs := (chars line).filter (fun c => c ≠ '\n' ∧ c ≠ '\r')
    if !cs.isEmpty then
      stdout.putStrLn ((answer (splitOn ' ' cs)).getD "ERR")
    loop stdin stdout

end Oracle

def main : IO Unit := do
  Oracle.loop (← IO.getStdin) (← IO.getStdout)
