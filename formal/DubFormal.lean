/-!
# Formal Specification & Proofs for `smithersai/dangerouslyusebrowser` (Dub)

Machine-checked Lean 4 proofs (zero custom axioms, zero unproven obligations)
covering three security- and protocol-critical invariants of Dub:

1. **`failOpen: false` security monotonicity** (`src/triggers.ts`):
   When `failOpen = false`, any network callback fault (exception or timeout)
   ALWAYS resolves to `.block` (never `.continue`), and tightening `failOpen`
   from `true` to `false` never produces a strictly more permissive decision.
2. **`stage: 'both'` response preservation** (`src/triggers.ts`, `src/plugins.ts`):
   A network hook registered with `stage = .both` matches BOTH `net.request`
   and `net.response`, strictly subsuming single-stage hooks; non-`once` rules
   remain active across request dispatch so response interception is preserved;
   and a `.continue` decision on a response preserves status and body verbatim.
3. **URL/origin confinement & untrusted MCP isolation** (`src/http.ts`, `src/auth.ts`):
   Requests with non-HTTP(S) schemes (`javascript:`, `file:`, `null`, etc.),
   foreign `Origin` hosts, or foreign `Host` headers are rejected (403);
   non-loopback binds refuse unauthenticated startup; and `untrusted` principals
   can neither retain privileged scopes nor invoke `UNTRUSTED_FORBIDDEN_TOOLS`
   (in single calls or JSON-RPC batch payloads).
-/

namespace DubFormal

-- ============================================================================
-- 1. `failOpen: false` Security Monotonicity (`src/triggers.ts`)
-- ============================================================================

/-- Callback channel routed through `TriggerEngine`. -/
inductive CallbackKind where
  | netRequest
  | netResponse
  | dialog
  | wsMessage
  | pageExposed
  deriving DecidableEq, Repr

/-- Decision returned to Chromium via `callback.respond`. -/
inductive CallbackDecision where
  | block
  | dialogDeny
  | exposedError
  | mock
  | modify
  | continuePass
  deriving DecidableEq, Repr

/-- Permissiveness rank (`block` / `dialogDeny` = 0 fail-closed, `continuePass` = 2 fail-open). -/
def CallbackDecision.permissiveness : CallbackDecision → Nat
  | .block => 0
  | .dialogDeny => 0
  | .exposedError => 0
  | .mock => 1
  | .modify => 1
  | .continuePass => 2

/-- Outcome of executing a trigger or direct callback handler. -/
inductive HandlerOutcome where
  | ok (decision : CallbackDecision)
  | threw
  | timedOut
  deriving DecidableEq, Repr

/-- Exact decision resolution model matching `TriggerEngine.dispatchDirectCallback`
    and `TriggerEngine.handleCallbackMessage`. -/
def resolveCallbackDecision (kind : CallbackKind) (failOpen : Bool)
    (outcome : HandlerOutcome) : CallbackDecision :=
  match outcome with
  | .ok dec => dec
  | .threw | .timedOut =>
      match kind with
      | .dialog => .dialogDeny
      | .pageExposed => .exposedError
      | .wsMessage => .continuePass
      | .netRequest | .netResponse =>
          if failOpen then .continuePass else .block

/-- Predicate identifying HTTP network callback stages. -/
def CallbackKind.isNetwork : CallbackKind → Bool
  | .netRequest | .netResponse => true
  | _ => false

/-- With `failOpen = false`, any exception or timeout on a network callback ALWAYS blocks. -/
theorem failOpen_false_blocks_on_network_fault (k : CallbackKind) (res : HandlerOutcome)
    (hNet : k.isNetwork = true)
    (hFault : res = .threw ∨ res = .timedOut) :
    resolveCallbackDecision k false res = .block := by
  cases k <;> simp [CallbackKind.isNetwork] at hNet
  · rcases hFault with rfl | rfl <;> rfl
  · rcases hFault with rfl | rfl <;> rfl

/-- With `failOpen = false`, a network fault NEVER falls through to `.continuePass`. -/
theorem failOpen_false_never_continues_on_fault (k : CallbackKind) (res : HandlerOutcome)
    (hNet : k.isNetwork = true)
    (hFault : res = .threw ∨ res = .timedOut) :
    resolveCallbackDecision k false res ≠ .continuePass := by
  rw [failOpen_false_blocks_on_network_fault k res hNet hFault]
  decide

/-- Security monotonicity: disabling `failOpen` (`false` vs `true`) NEVER produces a
    strictly more permissive decision for ANY callback kind or handler outcome. -/
theorem failOpen_security_monotonicity (k : CallbackKind) (res : HandlerOutcome) :
    (resolveCallbackDecision k false res).permissiveness ≤
    (resolveCallbackDecision k true res).permissiveness := by
  cases res with
  | ok dec => exact Nat.le_refl _
  | threw => cases k <;> decide
  | timedOut => cases k <;> decide

/-- Strict improvement on network faults: `failOpen = false` is strictly less permissive
    than `failOpen = true` whenever a network handler faults. -/
theorem failOpen_false_strictly_safer_on_fault (k : CallbackKind) (res : HandlerOutcome)
    (hNet : k.isNetwork = true)
    (hFault : res = .threw ∨ res = .timedOut) :
    (resolveCallbackDecision k false res).permissiveness <
    (resolveCallbackDecision k true res).permissiveness := by
  cases k <;> simp [CallbackKind.isNetwork] at hNet
  · rcases hFault with rfl | rfl <;> decide
  · rcases hFault with rfl | rfl <;> decide

/-- Dialog callbacks ALWAYS fail closed (`accept: false`) on handler faults regardless of `failOpen`. -/
theorem dialog_always_fails_closed (failOpen : Bool) (res : HandlerOutcome)
    (hFault : res = .threw ∨ res = .timedOut) :
    resolveCallbackDecision .dialog failOpen res = .dialogDeny := by
  rcases hFault with rfl | rfl <;> rfl

-- ============================================================================
-- 2. `stage: 'both'` Response Preservation (`src/triggers.ts`, `src/plugins.ts`)
-- ============================================================================

/-- Network interception stage configured on a rule or plugin hook. -/
inductive RuleStage where
  | request
  | response
  | both
  deriving DecidableEq, Repr

/-- Models `TriggerEngine.dispatchDirectCallback` stage matching:
    `cb.kind === msg.kind || (cb.stage === 'both' && (msg.kind === 'net.request' || msg.kind === 'net.response'))`. -/
def stageMatches (ruleKind : CallbackKind) (ruleStage : RuleStage) (msgKind : CallbackKind) : Bool :=
  (ruleKind == msgKind) ||
  (ruleStage == .both && (msgKind == .netRequest || msgKind == .netResponse))

/-- HTTP response payload passed through a response-stage hook. -/
structure HttpResponse where
  status : Nat
  body : String
  deriving DecidableEq, Repr

/-- Response-stage rewrite decision. -/
inductive ResponseRewrite where
  | continueUnchanged
  | modify (newStatus : Option Nat) (newBody : Option String)
  | block
  deriving DecidableEq, Repr

/-- Apply a response-stage decision to an incoming `HttpResponse`. -/
def applyResponseRewrite (resp : HttpResponse) : ResponseRewrite → Option HttpResponse
  | .continueUnchanged => some resp
  | .modify s b =>
      some { status := s.getD resp.status, body := b.getD resp.body }
  | .block => none

/-- A `stage: 'both'` handler ALWAYS matches both `net.request` and `net.response` callbacks. -/
theorem stage_both_matches_request_and_response (ruleKind : CallbackKind) :
    stageMatches ruleKind .both .netRequest = true ∧
    stageMatches ruleKind .both .netResponse = true := by
  simp [stageMatches]

/-- `stage: 'both'` is a superset of both `stage: 'request'` (for `netRequest`) and
    `stage: 'response'` (for `netResponse`). -/
theorem stage_both_subsumes_single_stages (msgKind : CallbackKind) :
    (stageMatches .netRequest .request msgKind = true → stageMatches .netRequest .both msgKind = true) ∧
    (stageMatches .netResponse .response msgKind = true → stageMatches .netRequest .both msgKind = true) := by
  cases msgKind <;> decide

/-- Single-stage `request` hooks never hijack `net.response`, and `response` hooks never hijack `net.request`. -/
theorem single_stage_isolation :
    stageMatches .netRequest .request .netResponse = false ∧
    stageMatches .netResponse .response .netRequest = false := by
  decide

/-- A `continueUnchanged` response decision preserves the original HTTP status and body verbatim. -/
theorem response_continue_preserves_payload (resp : HttpResponse) :
    applyResponseRewrite resp .continueUnchanged = some resp := rfl

/-- Modifying only headers/metadata (`newStatus = none, newBody = none`) preserves status and body verbatim. -/
theorem response_modify_none_preserves_payload (resp : HttpResponse) :
    applyResponseRewrite resp (.modify none none) = some resp := by
  cases resp
  rfl

/-- Active rule table entry for a network hook (`once = false` keeps the rule registered for responses). -/
structure HookRegistration where
  ruleId : String
  stage : RuleStage
  once : Bool
  failOpen : Bool
  deriving DecidableEq, Repr

/-- Update hook registry after firing on a request callback. -/
def afterRequestFire (hooks : List HookRegistration) (firedId : String) : List HookRegistration :=
  hooks.filter (fun h => !(h.ruleId == firedId && h.once))

/-- A persistent (`once = false`) `stage: 'both'` hook survives request-stage dispatch
    so the subsequent response stage is guaranteed to remain registered. -/
theorem stage_both_persistent_survives_request (hooks : List HookRegistration)
    (h : HookRegistration) (hIn : h ∈ hooks) (hPersist : h.once = false)
    (firedId : String) :
    h ∈ afterRequestFire hooks firedId := by
  unfold afterRequestFire
  exact List.mem_filter.mpr ⟨hIn, by simp [hPersist]⟩

-- ============================================================================
-- 3. URL/Origin Confinement & Untrusted MCP Isolation (`src/http.ts`, `src/auth.ts`)
-- ============================================================================

/-- Loopback host predicate matching `src/http.ts:isLoopback`. -/
def isLoopback (host : String) : Bool :=
  host == "127.0.0.1" || host == "::1" || host == "localhost"

/-- Listener startup security check matching `src/http.ts:listen`. -/
def listenerStartupAllowed (bindHost : String) (authRequired : Bool) : Bool :=
  isLoopback bindHost || authRequired

/-- Parsed HTTP `Origin` header (`none` indicates malformed or `"null"` origin). -/
structure ParsedOrigin where
  scheme : String
  host : String
  deriving DecidableEq, Repr

/-- Exact model of `src/http.ts:parseOriginHost` scheme restriction (`http:` or `https:` only). -/
def extractAllowedOriginHost (orig : Option ParsedOrigin) : Option String :=
  match orig with
  | none => none
  | some o =>
      if o.scheme == "http" || o.scheme == "https" then some o.host else none

/-- HTTP Host & Origin confinement gate matching `src/http.ts:listen`. -/
def httpBoundaryAllowed (allowedHosts : List String)
    (hostHeader : Option String) (originHeader : Option (Option ParsedOrigin)) : Bool :=
  match hostHeader with
  | none => false
  | some h =>
      if !allowedHosts.contains h then
        false
      else
        match originHeader with
        | none => true
        | some parsedOrig =>
            match extractAllowedOriginHost parsedOrig with
            | none => false
            | some oh => allowedHosts.contains oh

/-- Non-loopback listeners can NEVER start without authentication enabled. -/
theorem non_loopback_requires_auth (bindHost : String)
    (hNonLoopback : isLoopback bindHost = false) :
    listenerStartupAllowed bindHost false = false := by
  simp [listenerStartupAllowed, hNonLoopback]

/-- Missing or unrecognized `Host` headers are ALWAYS rejected. -/
theorem foreign_host_rejected (allowedHosts : List String) (h : String)
    (hNotIn : h ∉ allowedHosts) (orig : Option (Option ParsedOrigin)) :
    httpBoundaryAllowed allowedHosts (some h) orig = false := by
  simp [httpBoundaryAllowed, hNotIn]

/-- Any non-HTTP(S) Origin scheme (`file`, `javascript`, `data`, etc.) is ALWAYS rejected. -/
theorem non_http_origin_scheme_rejected (allowedHosts : List String)
    (hostHeader : Option String) (o : ParsedOrigin)
    (hNotHttp : o.scheme ≠ "http") (hNotHttps : o.scheme ≠ "https") :
    httpBoundaryAllowed allowedHosts hostHeader (some (some o)) = false := by
  cases hostHeader with
  | none => rfl
  | some h =>
      simp [httpBoundaryAllowed, extractAllowedOriginHost, hNotHttp, hNotHttps]

/-- A `"null"` / malformed Origin (`some none`) is ALWAYS rejected. -/
theorem null_origin_rejected (allowedHosts : List String) (hostHeader : Option String) :
    httpBoundaryAllowed allowedHosts hostHeader (some none) = false := by
  cases hostHeader with
  | none => rfl
  | some h =>
      simp [httpBoundaryAllowed, extractAllowedOriginHost]

/-- Any Origin whose host is outside `allowedHosts` is ALWAYS rejected. -/
theorem foreign_origin_host_rejected (allowedHosts : List String)
    (hostHeader : Option String) (o : ParsedOrigin)
    (hNotAllowed : o.host ∉ allowedHosts) :
    httpBoundaryAllowed allowedHosts hostHeader (some (some o)) = false := by
  cases hostHeader with
  | none => rfl
  | some h =>
      unfold httpBoundaryAllowed extractAllowedOriginHost
      by_cases hs : (o.scheme == "http" || o.scheme == "https") = true
      · simp [hs, hNotAllowed]
      · simp [hs]

/-- Exact privileged tool set denied to untrusted principals (`src/http.ts:UNTRUSTED_FORBIDDEN_TOOLS`). -/
def untrustedForbiddenTools : List String :=
  [ "profile_attach"
  , "plugin_load"
  , "plugin_unload"
  , "plugin_reload"
  , "quit"
  ]

/-- Trust tier of an authenticated principal. -/
inductive TrustLevel where
  | trusted
  | untrusted
  deriving DecidableEq, Repr

/-- JSON-RPC MCP call descriptor. -/
structure McpCall where
  method : String
  toolName : Option String
  deriving DecidableEq, Repr

/-- Exact model of `src/http.ts:checkUntrustedMcpGate` across single or batch JSON-RPC payloads. -/
def isBlockedByUntrustedGate (trust : TrustLevel) (batch : List McpCall) : Bool :=
  match trust with
  | .trusted => false
  | .untrusted =>
      batch.any (fun c =>
        c.method == "tools/call" &&
        match c.toolName with
        | some name => untrustedForbiddenTools.contains name
        | none => false)

/-- Any JSON-RPC batch containing a `tools/call` for a forbidden tool is ALWAYS blocked
    for `untrusted` principals, regardless of surrounding benign calls in the batch. -/
theorem untrusted_forbidden_tool_always_blocked (batch : List McpCall) (tool : String)
    (hForb : tool ∈ untrustedForbiddenTools)
    (hInBatch : { method := "tools/call", toolName := some tool } ∈ batch) :
    isBlockedByUntrustedGate .untrusted batch = true := by
  unfold isBlockedByUntrustedGate
  apply List.any_eq_true.mpr
  refine ⟨{ method := "tools/call", toolName := some tool }, hInBatch, ?_⟩
  simp [hForb]

/-- Privileged auth scopes stripped from untrusted tokens (`src/auth.ts`). -/
def privilegedScopes : List String :=
  [ "mcp:admin"
  , "auth:mint"
  , "cache:write"
  , "plugin:manage"
  , "profile:attach"
  ]

/-- Scope attenuation applied when minting tokens for `untrusted` principals. -/
def attenuateScopes (trust : TrustLevel) (requested : List String) : List String :=
  match trust with
  | .trusted => requested
  | .untrusted => requested.filter (fun s => !privilegedScopes.contains s)

/-- Untrusted tokens NEVER retain any privileged scope, regardless of requested scopes. -/
theorem untrusted_scope_attenuation_sound (requested : List String) (s : String)
    (hPriv : s ∈ privilegedScopes) :
    s ∉ attenuateScopes .untrusted requested := by
  intro hMem
  unfold attenuateScopes at hMem
  have hFilt := (List.mem_filter.mp hMem).2
  simp [hPriv] at hFilt

end DubFormal
