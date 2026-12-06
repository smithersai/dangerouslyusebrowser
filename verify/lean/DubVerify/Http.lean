import DubVerify.Auth

/-!
# Listener startup and Host/Origin confinement (`src/policy.ts`, `src/http.ts`)
-/

namespace DubVerify

/-- `isLoopback`. -/
def isLoopback (host : String) : Bool :=
  host = "127.0.0.1" || host = "::1" || host = "localhost"

/-- `listenerStartupAllowed`. -/
def listenerStartupAllowed (host : String) (authRequired : Bool) : Bool :=
  isLoopback host || authRequired

inductive BoundaryDecision where
  | ok
  | hostDenied
  | originDenied
  deriving DecidableEq, Repr

/-- `boundaryDecision`. `host` is the Host header after ASCII lower-casing (`none` when the
    header is missing or empty). `originHost` is `none` when the Origin header did not parse
    as an http(s) URL. -/
def boundaryDecision (allowed : List String) (host : Option String) (originPresent : Bool)
    (originHost : Option String) : BoundaryDecision :=
  match host with
  | none => .hostDenied
  | some h =>
    if h ∉ allowed then .hostDenied
    else if originPresent then
      match originHost with
      | none => .originDenied
      | some o => if o ∈ allowed then .ok else .originDenied
    else .ok

/-- A non-loopback listener never starts without authentication. -/
theorem non_loopback_requires_auth (host : String) (h : isLoopback host = false) :
    listenerStartupAllowed host false = false := by
  simp [listenerStartupAllowed, h]

theorem listener_allowed_iff (host : String) (authRequired : Bool) :
    listenerStartupAllowed host authRequired = true ↔ isLoopback host = true ∨ authRequired = true := by
  simp [listenerStartupAllowed]

/-- A request passes the boundary exactly when its Host is allowed and, if it sent an Origin,
    that Origin parsed to an allowed host. -/
theorem boundary_ok_iff (allowed : List String) (host : Option String) (originPresent : Bool)
    (originHost : Option String) :
    boundaryDecision allowed host originPresent originHost = .ok ↔
      (∃ h, host = some h ∧ h ∈ allowed) ∧
      (originPresent = true → ∃ o, originHost = some o ∧ o ∈ allowed) := by
  unfold boundaryDecision
  cases host with
  | none => simp
  | some h =>
    by_cases hIn : h ∈ allowed
    · cases originPresent with
      | false => simp [hIn]
      | true =>
        cases originHost with
        | none => simp [hIn]
        | some o =>
          by_cases hO : o ∈ allowed
          · simp [hIn, hO]
          · simp [hIn, hO]
    · simp [hIn]

theorem missing_host_rejected (allowed : List String) (originPresent : Bool)
    (originHost : Option String) :
    boundaryDecision allowed none originPresent originHost = .hostDenied := rfl

theorem foreign_host_rejected (allowed : List String) (h : String) (hNotIn : h ∉ allowed)
    (originPresent : Bool) (originHost : Option String) :
    boundaryDecision allowed (some h) originPresent originHost = .hostDenied := by
  simp [boundaryDecision, hNotIn]

/-- A `null`, malformed or non-http(s) Origin is rejected even when the Host is allowed. -/
theorem unparseable_origin_rejected (allowed : List String) (h : String) (hIn : h ∈ allowed) :
    boundaryDecision allowed (some h) true none = .originDenied := by
  simp [boundaryDecision, hIn]

theorem foreign_origin_rejected (allowed : List String) (h o : String) (hIn : h ∈ allowed)
    (hNotIn : o ∉ allowed) :
    boundaryDecision allowed (some h) true (some o) = .originDenied := by
  simp [boundaryDecision, hIn, hNotIn]

/-- The boundary never returns `ok` for an Origin outside the allow-list, whatever the Host. -/
theorem foreign_origin_never_ok (allowed : List String) (host : Option String) (o : String)
    (hNotIn : o ∉ allowed) :
    boundaryDecision allowed host true (some o) ≠ .ok := by
  intro h
  obtain ⟨_, hOrigin⟩ := (boundary_ok_iff allowed host true (some o)).mp h
  obtain ⟨o', ho', hIn⟩ := hOrigin rfl
  cases ho'
  exact hNotIn hIn

end DubVerify
