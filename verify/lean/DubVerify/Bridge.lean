/-!
# Native bridge bounds and stream-handle release (`src/policy.ts`, `native/dub_limits.h`, `native/addon.cc`)
-/

namespace DubVerify

def maxFrameBytes : Nat := 16777216
def maxTimeoutMs : Int := 300000

/-- `frameLengthValid` / `dub_limits::FrameLengthValid`. -/
def frameLengthValid (length : Nat) : Bool :=
  decide (1 ≤ length) && decide (length ≤ maxFrameBytes)

/-- `dub_limits::FrameBufferSize`. -/
def frameBufferSize (length : Nat) : Nat := length + 1

/-- `timeoutValid` / `dub_limits::TimeoutValid`, over whole milliseconds. -/
def timeoutValid (timeoutMs : Int) : Bool :=
  decide (1 ≤ timeoutMs) && decide (timeoutMs ≤ maxTimeoutMs)

/-- `envelopeShapeValid`. -/
def envelopeShapeValid (hasResult hasError : Bool) : Bool :=
  hasResult != hasError

/-- One character of a native method name after the first: `[a-z0-9_.]`, as a code point. -/
def methodTailCode (code : Nat) : Bool :=
  (decide (97 ≤ code) && decide (code ≤ 122)) || (decide (48 ≤ code) && decide (code ≤ 57)) ||
    decide (code = 95) || decide (code = 46)

def methodHeadCode (code : Nat) : Bool :=
  decide (97 ≤ code) && decide (code ≤ 122)

/-- `nativeMethodNameValid`: `/^[a-z][a-z0-9_.]*$/` over code points. -/
def nativeMethodNameValid : List Nat → Bool
  | [] => false
  | head :: tail => methodHeadCode head && tail.all methodTailCode

/-- A valid frame length fits the 4-byte length prefix and its buffer size cannot wrap a
    32-bit `size_t`. -/
theorem frame_length_bounds (length : Nat) (h : frameLengthValid length = true) :
    1 ≤ length ∧ length < 2 ^ 32 ∧ frameBufferSize length < 2 ^ 32 ∧
      frameBufferSize length = length + 1 := by
  have hb : decide (1 ≤ length) = true ∧ decide (length ≤ maxFrameBytes) = true := by
    simpa only [frameLengthValid, Bool.and_eq_true] using h
  have h1 : 1 ≤ length := of_decide_eq_true hb.1
  have h2 : length ≤ 16777216 := of_decide_eq_true hb.2
  refine ⟨h1, ?_, ?_, rfl⟩
  · omega
  · show length + 1 < 2 ^ 32
    omega

theorem zero_frame_rejected : frameLengthValid 0 = false := by decide

theorem oversized_frame_rejected (length : Nat) (h : maxFrameBytes < length) :
    frameLengthValid length = false := by
  simp [frameLengthValid]
  omega

/-- A valid timeout fits `unsigned` and the `int` that `poll(2)` takes. -/
theorem timeout_bounds (t : Int) (h : timeoutValid t = true) : 1 ≤ t ∧ t < 2 ^ 31 := by
  have hb : decide (1 ≤ t) = true ∧ decide (t ≤ maxTimeoutMs) = true := by
    simpa only [timeoutValid, Bool.and_eq_true] using h
  have h1 : 1 ≤ t := of_decide_eq_true hb.1
  have h2 : t ≤ 300000 := of_decide_eq_true hb.2
  exact ⟨h1, by omega⟩

/-- A reply envelope is accepted exactly when it has one of `result` and `error`, never both
    and never neither. -/
theorem envelope_exactly_one (hasResult hasError : Bool) :
    envelopeShapeValid hasResult hasError = true ↔
      (hasResult = true ∧ hasError = false) ∨ (hasResult = false ∧ hasError = true) := by
  cases hasResult <;> cases hasError <;> simp [envelopeShapeValid]

/-- Characters allowed in a method name need no JSON escaping: none is a quote, a backslash,
    a control character or non-ASCII. -/
theorem method_tail_code_json_safe (code : Nat) (h : methodTailCode code = true) :
    code ≠ 34 ∧ code ≠ 92 ∧ 32 ≤ code ∧ code < 127 := by
  simp [methodTailCode] at h
  omega

theorem method_name_json_safe (name : List Nat) (h : nativeMethodNameValid name = true) :
    ∀ code ∈ name, code ≠ 34 ∧ code ≠ 92 ∧ 32 ≤ code ∧ code < 127 := by
  cases name with
  | nil => simp [nativeMethodNameValid] at h
  | cons head tail =>
    simp [nativeMethodNameValid] at h
    intro code hMem
    rcases List.mem_cons.mp hMem with hEq | hIn
    · have hHead := h.1
      simp [methodHeadCode] at hHead
      omega
    · exact method_tail_code_json_safe code (h.2 code hIn)

theorem empty_method_name_rejected : nativeMethodNameValid [] = false := rfl

/-! ## Transfer progress (`dub_limits::RemainingAfter`) -/

/-- `RemainingAfter`. -/
def remainingAfter (remaining moved : Nat) : Nat := remaining - moved

/-- Each successful `recv`/`send` of `1..remaining` bytes strictly shrinks what is left and
    never underflows, so the transfer loops terminate and stay inside the buffer. -/
theorem transfer_progress (remaining moved : Nat) (hPos : 1 ≤ moved) (hLe : moved ≤ remaining) :
    remainingAfter remaining moved < remaining ∧ remainingAfter remaining moved + moved = remaining := by
  simp [remainingAfter]
  omega

/-! ## Threadsafe-function release (`StreamHandle::ReleaseTsfn`) -/

/-- State of the `tsfn_released` flag and how many times the function was released. -/
structure ReleaseState where
  released : Bool
  releaseCalls : Nat
  deriving DecidableEq, Repr

/-- One `ReleaseTsfn` attempt: an atomic exchange that releases only if the flag was clear. -/
def tryRelease (st : ReleaseState) : ReleaseState :=
  if st.released then st else { released := true, releaseCalls := st.releaseCalls + 1 }

/-- `attempts` racers (reader end, `close()`, GC finalizer) each try once, in any order. -/
def releaseAttempts : Nat → ReleaseState → ReleaseState
  | 0, st => st
  | n + 1, st => releaseAttempts n (tryRelease st)

theorem releaseAttempts_released (n : Nat) (st : ReleaseState) (h : st.released = true) :
    releaseAttempts n st = st := by
  induction n with
  | zero => rfl
  | succ n ih =>
    unfold releaseAttempts
    have : tryRelease st = st := by simp [tryRelease, h]
    rw [this]
    exact ih

/-- However many owners race to release the threadsafe function, it is released exactly once. -/
theorem tsfn_released_exactly_once (n : Nat) :
    (releaseAttempts (n + 1) { released := false, releaseCalls := 0 }).releaseCalls = 1 := by
  unfold releaseAttempts
  have h : tryRelease { released := false, releaseCalls := 0 } = { released := true, releaseCalls := 1 } := by
    simp [tryRelease]
  rw [h, releaseAttempts_released n _ rfl]

/-- Once Node finalizes the function (`OnTsfnFinalized` sets the flag), no later owner releases it. -/
theorem no_release_after_finalize (n : Nat) (calls : Nat) :
    (releaseAttempts n { released := true, releaseCalls := calls }).releaseCalls = calls := by
  rw [releaseAttempts_released n _ rfl]

end DubVerify
