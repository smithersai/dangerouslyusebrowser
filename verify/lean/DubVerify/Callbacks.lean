/-!
# Callback fault fallback and stage routing (`src/policy.ts`, `src/triggers.ts`)

`faultFallback` decides what Dub tells Chromium when a callback handler throws or times out.
Chromium reads a dialog reply with `accept` defaulting to true, so a dialog fault must answer
`accept: false` explicitly; `faultFallback` returns `dialogDeny` for every dialog fault.
-/

namespace DubVerify

inductive CallbackKind where
  | netRequest
  | netResponse
  | dialog
  | wsMessage
  | pageExposed
  deriving DecidableEq, Repr

inductive FaultFallback where
  | block
  | continuePass
  | dialogDeny
  | exposedError
  deriving DecidableEq, Repr

/-- The rule's `failOpen` option: `false`, `true`, or left undefined. -/
inductive FailOpen where
  | no
  | yes
  | undefined
  deriving DecidableEq, Repr

/-- `faultFallback`. -/
def faultFallback (kind : CallbackKind) (failOpen : FailOpen) : FaultFallback :=
  match kind with
  | .dialog => .dialogDeny
  | .pageExposed => .exposedError
  | .wsMessage => .continuePass
  | .netRequest | .netResponse =>
    match failOpen with
    | .no => .block
    | .yes | .undefined => .continuePass

/-- How much a fallback lets through: 0 is fail-closed, 1 is fail-open. -/
def FaultFallback.permissiveness : FaultFallback → Nat
  | .block | .dialogDeny | .exposedError => 0
  | .continuePass => 1

def CallbackKind.isNetwork : CallbackKind → Bool
  | .netRequest | .netResponse => true
  | _ => false

/-- With `failOpen: false`, a faulting network callback always blocks. -/
theorem failOpen_false_blocks_on_network_fault (k : CallbackKind) (h : k.isNetwork = true) :
    faultFallback k .no = .block := by
  cases k <;> simp [CallbackKind.isNetwork] at h <;> rfl

theorem failOpen_false_never_continues_on_network_fault (k : CallbackKind)
    (h : k.isNetwork = true) : faultFallback k .no ≠ .continuePass := by
  rw [failOpen_false_blocks_on_network_fault k h]
  decide

/-- Tightening `failOpen` to `false` never makes any fallback more permissive. -/
theorem failOpen_security_monotonicity (k : CallbackKind) (f : FailOpen) :
    (faultFallback k .no).permissiveness ≤ (faultFallback k f).permissiveness := by
  cases k <;> cases f <;> decide

/-- On a network fault `failOpen: false` is strictly safer than `failOpen: true`. -/
theorem failOpen_false_strictly_safer (k : CallbackKind) (h : k.isNetwork = true) :
    (faultFallback k .no).permissiveness < (faultFallback k .yes).permissiveness := by
  cases k <;> simp [CallbackKind.isNetwork] at h <;> decide

/-- A dialog fault always denies, whatever `failOpen` says. -/
theorem dialog_always_fails_closed (f : FailOpen) : faultFallback .dialog f = .dialogDeny := rfl

/-- An exposed-function fault always surfaces an error to the page. -/
theorem exposed_always_errors (f : FailOpen) : faultFallback .pageExposed f = .exposedError := rfl

/-- Only a network callback that did not opt out, or a WebSocket bridge event, fails open. -/
theorem fail_open_only_when_allowed (k : CallbackKind) (f : FailOpen)
    (h : faultFallback k f = .continuePass) :
    k = .wsMessage ∨ (k.isNetwork = true ∧ f ≠ .no) := by
  cases k <;> cases f <;> simp [faultFallback, CallbackKind.isNetwork] at h ⊢

/-! ## Stage routing -/

inductive RuleStage where
  | request
  | response
  | both
  | unset
  deriving DecidableEq, Repr

/-- `stageMatches`. -/
def stageMatches (callbackKind : CallbackKind) (stage : RuleStage) (messageKind : CallbackKind) : Bool :=
  callbackKind == messageKind || (stage == .both && messageKind.isNetwork)

theorem stage_both_matches_request_and_response (k : CallbackKind) :
    stageMatches k .both .netRequest = true ∧ stageMatches k .both .netResponse = true := by
  cases k <;> decide

theorem stage_both_subsumes_single_stages (k m : CallbackKind) (s : RuleStage)
    (h : stageMatches k s m = true) (hNet : m.isNetwork = true) :
    stageMatches k .both m = true := by
  cases k <;> cases m <;> simp [CallbackKind.isNetwork] at hNet <;> decide

theorem single_stage_isolation :
    stageMatches .netRequest .request .netResponse = false ∧
    stageMatches .netResponse .response .netRequest = false := by
  decide

/-- A `stage: 'both'` rule never captures a non-network callback of another kind. -/
theorem stage_both_never_captures_other_kinds (k m : CallbackKind)
    (hNet : m.isNetwork = false) (hNe : k ≠ m) : stageMatches k .both m = false := by
  cases k <;> cases m <;> simp [CallbackKind.isNetwork] at hNet <;> first | decide | exact absurd rfl hNe

/-! ## Response rewriting and rule persistence -/

structure HttpResponse where
  status : Nat
  body : String
  deriving DecidableEq, Repr

inductive ResponseRewrite where
  | continueUnchanged
  | modify (newStatus : Option Nat) (newBody : Option String)
  | block
  deriving DecidableEq, Repr

def applyResponseRewrite (resp : HttpResponse) : ResponseRewrite → Option HttpResponse
  | .continueUnchanged => some resp
  | .modify s b => some { status := s.getD resp.status, body := b.getD resp.body }
  | .block => none

theorem response_continue_preserves_payload (resp : HttpResponse) :
    applyResponseRewrite resp .continueUnchanged = some resp := rfl

theorem response_modify_none_preserves_payload (resp : HttpResponse) :
    applyResponseRewrite resp (.modify none none) = some resp := by
  cases resp
  rfl

structure HookRegistration where
  ruleId : String
  stage : RuleStage
  once : Bool
  deriving DecidableEq, Repr

def afterRequestFire (hooks : List HookRegistration) (firedId : String) : List HookRegistration :=
  hooks.filter (fun h => !(h.ruleId == firedId && h.once))

/-- A persistent (`once = false`) hook is still registered for the response stage after it
    fires on the request stage. -/
theorem persistent_hook_survives_request (hooks : List HookRegistration)
    (h : HookRegistration) (hIn : h ∈ hooks) (hPersist : h.once = false) (firedId : String) :
    h ∈ afterRequestFire hooks firedId := by
  unfold afterRequestFire
  exact List.mem_filter.mpr ⟨hIn, by simp [hPersist]⟩

end DubVerify
