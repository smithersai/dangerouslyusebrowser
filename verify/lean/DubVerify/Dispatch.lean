import DubVerify.Auth

/-!
# Untrusted-principal dispatch gate (`src/policy.ts`, `src/http.ts`)

Models `pathSegments`, `forbiddenToolCall` and `untrustedGateDecision`. Paths are character
lists so the slash handling reduces in the kernel.
-/

namespace DubVerify

/-- `UNTRUSTED_FORBIDDEN_TOOLS`. -/
def untrustedForbiddenTools : List String :=
  [ "profile_attach", "plugin_load", "plugin_unload", "plugin_reload", "quit"
  , "agent_configure", "net_rewrite", "downloads_config" ]

/-- `UNTRUSTED_FORBIDDEN_ARGUMENTS`: host-path arguments per tool. -/
def untrustedForbiddenArguments (tool : String) : List String :=
  if tool = "code_eval" then ["file"]
  else if tool = "exec" then ["file"]
  else if tool = "scripts_add" then ["file"]
  else if tool = "screenshot" then ["out"]
  else if tool = "trace_export" then ["out"]
  else []

/-- One JSON-RPC message as the gate sees it. `name = none` is a missing or non-string name. -/
structure GateCall where
  method : String
  name : Option String
  argumentKeys : List String
  deriving DecidableEq, Repr

/-- `forbiddenToolCall`. -/
def forbiddenToolCall (call : GateCall) : Option String :=
  if call.method ≠ "tools/call" then none
  else match call.name with
    | none => none
    | some name =>
      if name ∈ untrustedForbiddenTools then some name
      else if (untrustedForbiddenArguments name).any (fun key => decide (key ∈ call.argumentKeys)) then some name
      else none

/-- Splits on `/`, keeping empty segments. Always returns at least one segment. -/
def splitSlash : List Char → List (List Char)
  | [] => [[]]
  | c :: cs =>
    match splitSlash cs with
    | [] => [[]]
    | seg :: rest => if c = '/' then [] :: seg :: rest else (c :: seg) :: rest

/-- `pathSegments`: the non-empty segments of a path. -/
def pathSegments (path : List Char) : List (List Char) :=
  (splitSlash path).filter (fun seg => !seg.isEmpty)

def mcpSegment : List Char := ['m', 'c', 'p']

/-- The request addresses the MCP endpoint: its only non-empty segment is `mcp`. -/
def isMcpPath (path : List Char) : Bool :=
  decide (pathSegments path = [mcpSegment])

inductive GateDecision where
  | pass
  | route
  | tool (index : Nat) (name : String)
  deriving DecidableEq, Repr

/-- Index and name of the first forbidden call at or after `index`. -/
def firstForbidden : Nat → List GateCall → Option (Nat × String)
  | _, [] => none
  | index, call :: rest =>
    match forbiddenToolCall call with
    | some name => some (index, name)
    | none => firstForbidden (index + 1) rest

/-- `untrustedGateDecision`. -/
def untrustedGateDecision (principalPresent : Bool) (trust : String) (path : List Char)
    (calls : List GateCall) : GateDecision :=
  if !principalPresent || (effectiveTrust trust).isTrusted then .pass
  else if !isMcpPath path then .route
  else match firstForbidden 0 calls with
    | some (index, name) => .tool index name
    | none => .pass

/-! ## Path spellings -/

theorem mcp_path_plain : isMcpPath ['/', 'm', 'c', 'p'] = true := by decide
theorem mcp_path_trailing_slash : isMcpPath ['/', 'm', 'c', 'p', '/'] = true := by decide
theorem mcp_path_double_slash : isMcpPath ['/', '/', 'm', 'c', 'p', '/', '/'] = true := by decide
theorem rest_route_is_not_mcp :
    isMcpPath ['/', 'p', 'l', 'u', 'g', 'i', 'n', '/', 'l', 'o', 'a', 'd'] = false := by decide
theorem mcp_subpath_is_not_mcp : isMcpPath ['/', 'm', 'c', 'p', '/', 'x'] = false := by decide
theorem root_is_not_mcp : isMcpPath ['/'] = false := by decide

/-! ## Forbidden calls -/

/-- Every listed tool is forbidden, whatever arguments accompany it. -/
theorem forbidden_tool_detected (name : String) (keys : List String)
    (h : name ∈ untrustedForbiddenTools) :
    forbiddenToolCall { method := "tools/call", name := some name, argumentKeys := keys } = some name := by
  simp [forbiddenToolCall, h]

/-- A host-path argument makes an otherwise allowed tool forbidden. -/
theorem forbidden_argument_detected (name key : String) (keys : List String)
    (hKey : key ∈ untrustedForbiddenArguments name) (hPresent : key ∈ keys) :
    forbiddenToolCall { method := "tools/call", name := some name, argumentKeys := keys } = some name := by
  unfold forbiddenToolCall
  by_cases hTool : name ∈ untrustedForbiddenTools
  · simp [hTool]
  · have hAny : (untrustedForbiddenArguments name).any (fun key => decide (key ∈ keys)) = true := by
      rw [List.any_eq_true]
      exact ⟨key, hKey, by simp [hPresent]⟩
    simp [hTool, hAny]

theorem code_eval_file_forbidden (keys : List String) (h : "file" ∈ keys) :
    forbiddenToolCall { method := "tools/call", name := some "code_eval", argumentKeys := keys } = some "code_eval" :=
  forbidden_argument_detected "code_eval" "file" keys (by simp [untrustedForbiddenArguments]) h

/-- Only `tools/call` messages can be forbidden. -/
theorem non_tool_call_not_forbidden (call : GateCall) (h : call.method ≠ "tools/call") :
    forbiddenToolCall call = none := by
  simp [forbiddenToolCall, h]

/-! ## Batch scanning -/

theorem firstForbidden_none_iff (calls : List GateCall) :
    ∀ index, firstForbidden index calls = none ↔ ∀ c ∈ calls, forbiddenToolCall c = none := by
  induction calls with
  | nil => intro index; simp [firstForbidden]
  | cons call rest ih =>
    intro index
    unfold firstForbidden
    cases hc : forbiddenToolCall call with
    | some name =>
      dsimp only
      constructor
      · intro h; cases h
      · intro h
        have hCall := h call List.mem_cons_self
        rw [hc] at hCall
        cases hCall
    | none =>
      simp only
      rw [ih (index + 1)]
      constructor
      · intro h c hMem
        rcases List.mem_cons.mp hMem with hEq | hIn
        · rw [hEq]; exact hc
        · exact h c hIn
      · intro h c hMem
        exact h c (List.mem_cons_of_mem call hMem)

/-! ## Gate decisions -/

/-- Trusted principals pass the gate. -/
theorem trusted_passes (path : List Char) (calls : List GateCall) :
    untrustedGateDecision true "trusted" path calls = .pass := by
  simp [untrustedGateDecision, effectiveTrust, Trust.isTrusted]

/-- Anonymous loopback requests (no principal) pass the gate. -/
theorem anonymous_passes (trust : String) (path : List Char) (calls : List GateCall) :
    untrustedGateDecision false trust path calls = .pass := by
  simp [untrustedGateDecision]

/-- The gate passes a non-trusted principal exactly when the request addresses `/mcp` and no
    message in the body is a forbidden call. -/
theorem untrusted_pass_iff (trust : String) (path : List Char) (calls : List GateCall)
    (hTrust : trust ≠ "trusted") :
    untrustedGateDecision true trust path calls = .pass ↔
      isMcpPath path = true ∧ ∀ c ∈ calls, forbiddenToolCall c = none := by
  unfold untrustedGateDecision
  rw [effectiveTrust_unknown_is_untrusted trust hTrust]
  cases hPath : isMcpPath path with
  | false => simp [Trust.isTrusted]
  | true =>
    simp only [Trust.isTrusted]
    cases hF : firstForbidden 0 calls with
    | none =>
      have := (firstForbidden_none_iff calls 0).mp hF
      simp
      exact this
    | some hit =>
      have hNot : ¬ (∀ c ∈ calls, forbiddenToolCall c = none) := by
        intro hAll
        have := (firstForbidden_none_iff calls 0).mpr hAll
        rw [hF] at this
        cases this
      simp
      apply Classical.byContradiction
      intro hNo
      apply hNot
      intro c hc
      apply Classical.byContradiction
      intro hne
      exact hNo ⟨c, hc, hne⟩

/-- Any spelling that is not the MCP endpoint is closed to a non-trusted principal, so REST
    command routes cannot carry a forbidden command around the body inspection. -/
theorem untrusted_non_mcp_route_blocked (trust : String) (path : List Char)
    (calls : List GateCall) (hTrust : trust ≠ "trusted") (hPath : isMcpPath path = false) :
    untrustedGateDecision true trust path calls = .route := by
  unfold untrustedGateDecision
  rw [effectiveTrust_unknown_is_untrusted trust hTrust]
  simp [Trust.isTrusted, hPath]

/-- A forbidden call anywhere in a batch blocks the whole request for a non-trusted principal. -/
theorem untrusted_forbidden_call_never_passes (trust : String) (path : List Char)
    (calls : List GateCall) (hTrust : trust ≠ "trusted")
    (call : GateCall) (hIn : call ∈ calls) (hForbidden : forbiddenToolCall call ≠ none) :
    untrustedGateDecision true trust path calls ≠ .pass := by
  intro hPass
  have h := ((untrusted_pass_iff trust path calls hTrust).mp hPass).2 call hIn
  exact hForbidden h

end DubVerify
