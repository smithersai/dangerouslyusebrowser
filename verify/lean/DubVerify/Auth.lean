/-!
# One-time tokens, sessions and scope attenuation (`src/policy.ts`, `src/auth.ts`)

Each definition mirrors one pure function in `src/policy.ts`. `verify/oracle/differential.mjs`
replays random inputs through both and requires identical answers, and
`verify/smt/model_pins.json` pins the TypeScript source text.
-/

namespace DubVerify

inductive Trust where
  | trusted
  | untrusted
  deriving DecidableEq, Repr

def Trust.isTrusted : Trust → Bool
  | .trusted => true
  | .untrusted => false

inductive Role where
  | maintainer
  | contributor
  | sandbox
  | agent
  | viewer
  deriving DecidableEq, Repr

inductive Scope where
  | mcpRead
  | mcpWrite
  | mcpAdmin
  | authMint
  | cacheRead
  | cacheWrite
  | pluginManage
  | profileAttach
  deriving DecidableEq, Repr

/-- `PRIVILEGED_SCOPES` in `src/policy.ts`. -/
def Scope.privileged : Scope → Bool
  | .mcpAdmin | .authMint | .cacheWrite | .pluginManage | .profileAttach => true
  | .mcpRead | .mcpWrite | .cacheRead => false

/-- `effectiveTrust`: only the exact string `trusted` is trusted. -/
def effectiveTrust (trust : String) : Trust :=
  if trust = "trusted" then .trusted else .untrusted

/-- `defaultTrustForRole`. -/
def defaultTrustForRole : Role → Trust
  | .maintainer | .sandbox => .trusted
  | .contributor | .agent | .viewer => .untrusted

/-- The `trust` option of a mint request: omitted, a known tier, or any other value. -/
inductive TrustArg where
  | omitted
  | known (trust : Trust)
  | unknown
  deriving DecidableEq, Repr

inductive MintDecision where
  | ok
  | badPrincipal
  | badRole
  | badTrust
  | roleTrustConflict
  | badTtl
  | badSessionTtl
  | badScope
  deriving DecidableEq, Repr

def minTtlMs : Int := 1000
def maxOttTtlMs : Int := 900000
def maxSessionTtlMs : Int := 86400000
def maxPrincipalLength : Nat := 128
def ottPruneGraceMs : Int := 60000

def resolveTrust (role : Role) : TrustArg → Trust
  | .known t => t
  | _ => defaultTrustForRole role

def roleTrustConflict (role : Role) (trust : Trust) : Bool :=
  trust.isTrusted && (role == .viewer || role == .contributor)

def ttlInRange (max : Int) : Option Int → Bool
  | none => false
  | some ttl => decide (minTtlMs ≤ ttl) && decide (ttl ≤ max)

/-- `mintDecision`. `role = none` is an unknown role string; a ttl of `none` is NaN or ±Infinity. -/
def mintDecision (principalLength : Nat) (role : Option Role) (trust : TrustArg)
    (ttlMs sessionTtlMs : Option Int) (scopesKnown : Bool) : MintDecision :=
  if principalLength < 1 || principalLength > maxPrincipalLength then .badPrincipal
  else match role with
    | none => .badRole
    | some r =>
      if trust = .unknown then .badTrust
      else if roleTrustConflict r (resolveTrust r trust) then .roleTrustConflict
      else if !ttlInRange maxOttTtlMs ttlMs then .badTtl
      else if !ttlInRange maxSessionTtlMs sessionTtlMs then .badSessionTtl
      else if !scopesKnown then .badScope
      else .ok

def pushUnique (acc : List Scope) (s : Scope) : List Scope :=
  if s ∈ acc then acc else acc ++ [s]

def keepStep (trust : Trust) (acc : List Scope) (s : Scope) : List Scope :=
  if !trust.isTrusted && s.privileged then acc else pushUnique acc s

def keptScopes (trust : Trust) (requested : List Scope) : List Scope :=
  requested.foldl (keepStep trust) []

/-- `attenuateScopes`. -/
def attenuateScopes (trust : Trust) (requested : List Scope) : List Scope :=
  match keptScopes trust requested with
  | [] => [.mcpRead]
  | kept => kept

inductive RedeemDecision where
  | ok
  | invalid
  | replay
  | expired
  deriving DecidableEq, Repr

/-- `redeemDecision`. -/
def redeemDecision (wellFormed matched used : Bool) (nowMs expiresAtMs : Int) : RedeemDecision :=
  if !wellFormed || !matched then .invalid
  else if used then .replay
  else if nowMs > expiresAtMs then .expired
  else .ok

/-- `sessionAccepts`. -/
def sessionAccepts (matched revoked : Bool) (nowMs expiresAtMs : Int) : Bool :=
  matched && !revoked && decide (nowMs ≤ expiresAtMs)

/-- `ottPrunable`. -/
def ottPrunable (nowMs expiresAtMs : Int) : Bool :=
  decide (expiresAtMs + ottPruneGraceMs < nowMs)

inductive AccessDecision where
  | ok
  | unauthorized
  | forbidden
  deriving DecidableEq, Repr

/-- `requestAuthDecision`. -/
def requestAuthDecision (authRequired principalPresent : Bool) : AccessDecision :=
  if authRequired && !principalPresent then .unauthorized else .ok

/-- `privilegedAuthRouteDecision`. -/
def privilegedAuthRouteDecision (authRequired principalPresent : Bool) (trust : String)
    (hasMintScope : Bool) : AccessDecision :=
  if !authRequired then .ok
  else if !principalPresent then .unauthorized
  else if (effectiveTrust trust).isTrusted && hasMintScope then .ok
  else .forbidden

/-! ## Trust is fail-closed -/

theorem effectiveTrust_trusted_iff (trust : String) :
    effectiveTrust trust = .trusted ↔ trust = "trusted" := by
  unfold effectiveTrust
  by_cases h : trust = "trusted"
  · simp [h]
  · simp [h]

theorem effectiveTrust_unknown_is_untrusted (trust : String) (h : trust ≠ "trusted") :
    effectiveTrust trust = .untrusted := by
  unfold effectiveTrust
  simp [h]

/-! ## Mint validation -/

/-- An accepted mint request satisfies every bound the token store relies on. -/
theorem mint_ok_sound (n : Nat) (role : Option Role) (trust : TrustArg)
    (ttl sttl : Option Int) (known : Bool)
    (h : mintDecision n role trust ttl sttl known = .ok) :
    1 ≤ n ∧ n ≤ maxPrincipalLength ∧ trust ≠ .unknown ∧ known = true ∧
    ttlInRange maxOttTtlMs ttl = true ∧ ttlInRange maxSessionTtlMs sttl = true ∧
    ∃ r, role = some r ∧ roleTrustConflict r (resolveTrust r trust) = false := by
  unfold mintDecision at h
  split at h
  · cases h
  · rename_i hLen
    cases role with
    | none => cases h
    | some r =>
      simp only at h
      split at h
      · cases h
      · rename_i hTrust
        split at h
        · cases h
        · rename_i hConflict
          split at h
          · cases h
          · rename_i hTtl
            split at h
            · cases h
            · rename_i hSttl
              split at h
              · cases h
              · rename_i hKnown
                simp at hLen hConflict hTtl hSttl hKnown
                exact ⟨by omega, by omega, hTrust, hKnown, hTtl, hSttl, r, rfl, hConflict⟩

/-- A viewer or contributor can never be minted with trusted privileges. -/
theorem mint_ok_viewer_contributor_untrusted (n : Nat) (r : Role) (trust : TrustArg)
    (ttl sttl : Option Int) (known : Bool)
    (h : mintDecision n (some r) trust ttl sttl known = .ok)
    (hRole : r = .viewer ∨ r = .contributor) :
    resolveTrust r trust = .untrusted := by
  obtain ⟨_, _, _, _, _, _, r', hr', hConflict⟩ := mint_ok_sound n (some r) trust ttl sttl known h
  cases hr'
  cases hT : resolveTrust r trust with
  | untrusted => rfl
  | trusted =>
    rw [hT] at hConflict
    rcases hRole with rfl | rfl <;> simp [roleTrustConflict, Trust.isTrusted] at hConflict

/-- An accepted ttl lies in the documented window. -/
theorem ttlInRange_sound (max : Int) (ttl : Option Int) (h : ttlInRange max ttl = true) :
    ∃ t, ttl = some t ∧ minTtlMs ≤ t ∧ t ≤ max := by
  cases ttl with
  | none => simp [ttlInRange] at h
  | some t =>
    simp [ttlInRange] at h
    exact ⟨t, rfl, h.1, h.2⟩

/-- An unknown trust value is rejected before any token is stored. -/
theorem mint_unknown_trust_rejected (n : Nat) (role : Option Role)
    (ttl sttl : Option Int) (known : Bool) :
    mintDecision n role .unknown ttl sttl known ≠ .ok := by
  intro h
  exact (mint_ok_sound n role .unknown ttl sttl known h).2.2.1 rfl

/-! ## Scope attenuation -/

theorem foldl_invariant {α β : Type} (P : β → Prop) (f : β → α → β)
    (step : ∀ b a, P b → P (f b a)) : ∀ (l : List α) (b : β), P b → P (l.foldl f b)
  | [], _, hb => hb
  | a :: l, b, hb => foldl_invariant P f step l (f b a) (step b a hb)

theorem mem_pushUnique (acc : List Scope) (s x : Scope) :
    x ∈ pushUnique acc s ↔ x ∈ acc ∨ x = s := by
  unfold pushUnique
  split
  · rename_i hm
    constructor
    · intro h; exact Or.inl h
    · intro h
      rcases h with h | h
      · exact h
      · rw [h]; exact hm
  · simp [List.mem_append]

theorem mem_keepStep (trust : Trust) (acc : List Scope) (s x : Scope)
    (h : x ∈ keepStep trust acc s) :
    x ∈ acc ∨ (x = s ∧ (trust.isTrusted = true ∨ s.privileged = false)) := by
  unfold keepStep at h
  split at h
  · exact Or.inl h
  · rename_i hc
    rcases (mem_pushUnique acc s x).mp h with h | h
    · exact Or.inl h
    · refine Or.inr ⟨h, ?_⟩
      cases hT : trust.isTrusted with
      | true => exact Or.inl rfl
      | false =>
        cases hP : s.privileged with
        | false => exact Or.inr rfl
        | true => rw [hT, hP] at hc; simp at hc

/-- Every kept scope was requested, and for an untrusted principal it is unprivileged. -/
theorem keptScopes_sound (trust : Trust) (requested : List Scope) :
    ∀ x ∈ keptScopes trust requested,
      x ∈ requested ∧ (trust.isTrusted = true ∨ x.privileged = false) := by
  unfold keptScopes
  suffices h : ∀ (l : List Scope) (acc : List Scope),
      (∀ x ∈ acc, x ∈ requested ∧ (trust.isTrusted = true ∨ x.privileged = false)) →
      (∀ x ∈ l, x ∈ requested) →
      ∀ x ∈ l.foldl (keepStep trust) acc,
        x ∈ requested ∧ (trust.isTrusted = true ∨ x.privileged = false) by
    exact h requested [] (by intro x hx; cases hx) (by intro x hx; exact hx)
  intro l
  induction l with
  | nil => intro acc hAcc _; exact hAcc
  | cons a l ih =>
    intro acc hAcc hSub
    apply ih (keepStep trust acc a)
    · intro x hx
      rcases mem_keepStep trust acc a x hx with h | ⟨h, hp⟩
      · exact hAcc x h
      · rw [h]
        exact ⟨hSub a (List.mem_cons_self), hp⟩
    · intro x hx
      exact hSub x (List.mem_cons_of_mem a hx)

/-- An untrusted token never carries a privileged scope, whatever was requested. -/
theorem untrusted_scopes_never_privileged (requested : List Scope) :
    ∀ x ∈ attenuateScopes .untrusted requested, x.privileged = false := by
  intro x hx
  unfold attenuateScopes at hx
  split at hx
  · simp at hx
    rw [hx]; rfl
  · rcases (keptScopes_sound .untrusted requested x hx).2 with h | h
    · simp [Trust.isTrusted] at h
    · exact h

/-- Attenuation never invents authority: every scope was requested, or is the read-only fallback. -/
theorem attenuateScopes_subset (trust : Trust) (requested : List Scope) :
    ∀ x ∈ attenuateScopes trust requested, x ∈ requested ∨ x = .mcpRead := by
  intro x hx
  unfold attenuateScopes at hx
  split at hx
  · simp at hx
    exact Or.inr hx
  · exact Or.inl (keptScopes_sound trust requested x hx).1

/-- A minted token always carries at least one scope. -/
theorem attenuateScopes_nonempty (trust : Trust) (requested : List Scope) :
    attenuateScopes trust requested ≠ [] := by
  unfold attenuateScopes
  split
  · simp
  · rename_i h
    exact fun hEq => h hEq

theorem pushUnique_nodup (acc : List Scope) (s : Scope) (h : acc.Nodup) :
    (pushUnique acc s).Nodup := by
  unfold pushUnique
  split
  · exact h
  · rename_i hm
    rw [List.nodup_append]
    refine ⟨h, by simp, ?_⟩
    intro a ha b hb
    simp at hb
    rw [hb]
    intro hEq
    exact hm (hEq ▸ ha)

/-- Kept scopes contain no duplicates. -/
theorem keptScopes_nodup (trust : Trust) (requested : List Scope) :
    (keptScopes trust requested).Nodup := by
  unfold keptScopes
  apply foldl_invariant (fun acc => acc.Nodup) (keepStep trust)
  · intro acc s h
    unfold keepStep
    split
    · exact h
    · exact pushUnique_nodup acc s h
  · exact List.nodup_nil

theorem keepStep_mono (trust : Trust) (acc : List Scope) (s x : Scope) (h : x ∈ acc) :
    x ∈ keepStep trust acc s := by
  unfold keepStep
  split
  · exact h
  · exact (mem_pushUnique acc s x).mpr (Or.inl h)

theorem foldl_keepStep_mono (trust : Trust) (l : List Scope) :
    ∀ (acc : List Scope) (x : Scope), x ∈ acc → x ∈ l.foldl (keepStep trust) acc := by
  induction l with
  | nil => intro acc x h; exact h
  | cons a l ih => intro acc x h; exact ih (keepStep trust acc a) x (keepStep_mono trust acc a x h)

/-- A trusted principal keeps every scope it requested. -/
theorem trusted_scopes_complete (requested : List Scope) :
    ∀ x ∈ requested, x ∈ attenuateScopes .trusted requested := by
  have key : ∀ (l : List Scope) (acc : List Scope) (x : Scope),
      x ∈ l → x ∈ l.foldl (keepStep .trusted) acc := by
    intro l
    induction l with
    | nil => intro acc x h; cases h
    | cons a l ih =>
      intro acc x h
      rcases List.mem_cons.mp h with h | h
      · have hStep : a ∈ keepStep .trusted acc a := by
          unfold keepStep
          split
          · rename_i hc
            simp [Trust.isTrusted] at hc
          · exact (mem_pushUnique acc a a).mpr (Or.inr rfl)
        rw [h]
        exact foldl_keepStep_mono .trusted l (keepStep .trusted acc a) a hStep
      · exact ih (keepStep .trusted acc a) x h
  intro x hx
  have hk : x ∈ keptScopes .trusted requested := key requested [] x hx
  unfold attenuateScopes
  split
  · rename_i hEmpty
    rw [hEmpty] at hk
    cases hk
  · exact hk

/-! ## One-time-token redemption -/

/-- A token record: whether it was consumed, and when it expires. -/
structure OttState where
  used : Bool
  expiresAtMs : Int
  deriving DecidableEq, Repr

/-- One redemption attempt against a stored, well-formed token, as `redeemOneTimeToken` runs it:
    `ok` and `expired` both set `used`. -/
def redeemStep (st : OttState) (nowMs : Int) : RedeemDecision × OttState :=
  match redeemDecision true true st.used nowMs st.expiresAtMs with
  | .ok => (.ok, { st with used := true })
  | .expired => (.expired, { st with used := true })
  | d => (d, st)

/-- Decisions for a whole sequence of attempts at the given times. -/
def redeemMany : OttState → List Int → List RedeemDecision
  | _, [] => []
  | st, now :: rest => (redeemStep st now).1 :: redeemMany (redeemStep st now).2 rest

theorem redeem_malformed_invalid (matched used : Bool) (now exp : Int) :
    redeemDecision false matched used now exp = .invalid := by
  simp [redeemDecision]

theorem redeem_unmatched_invalid (wellFormed used : Bool) (now exp : Int) :
    redeemDecision wellFormed false used now exp = .invalid := by
  simp [redeemDecision]

/-- Redemption succeeds only for a well-formed, matched, unused, unexpired token. -/
theorem redeem_ok_iff (wellFormed matched used : Bool) (now exp : Int) :
    redeemDecision wellFormed matched used now exp = .ok ↔
      wellFormed = true ∧ matched = true ∧ used = false ∧ now ≤ exp := by
  unfold redeemDecision
  cases wellFormed <;> cases matched <;> cases used <;> simp

theorem redeemStep_used (st : OttState) (now : Int) (h : st.used = true) :
    redeemStep st now = (.replay, st) := by
  unfold redeemStep redeemDecision
  simp [h]

/-- After a successful or expired attempt the token is consumed. -/
theorem redeemStep_consumes (st : OttState) (now : Int)
    (h : (redeemStep st now).1 = .ok ∨ (redeemStep st now).1 = .expired) :
    (redeemStep st now).2.used = true := by
  unfold redeemStep at h ⊢
  cases hd : redeemDecision true true st.used now st.expiresAtMs with
  | ok => rfl
  | expired => rfl
  | invalid => rw [hd] at h; simp at h
  | replay => rw [hd] at h; simp at h

theorem redeemMany_used_no_ok (times : List Int) :
    ∀ st : OttState, st.used = true → (redeemMany st times).count .ok = 0 := by
  induction times with
  | nil => intro st _; rfl
  | cons now rest ih =>
    intro st h
    unfold redeemMany
    rw [redeemStep_used st now h]
    simp
    exact ih st h

/-- Single use: across any sequence of attempts at any times, at most one succeeds. -/
theorem redeem_at_most_once (times : List Int) :
    ∀ st : OttState, (redeemMany st times).count .ok ≤ 1 := by
  induction times with
  | nil => intro st; simp [redeemMany]
  | cons now rest ih =>
    intro st
    unfold redeemMany
    cases hd : (redeemStep st now).1 with
    | ok =>
      have hUsed := redeemStep_consumes st now (Or.inl hd)
      have hRest := redeemMany_used_no_ok rest (redeemStep st now).2 hUsed
      simp [hRest]
    | invalid =>
      have := ih (redeemStep st now).2
      simp
      exact this
    | replay =>
      have := ih (redeemStep st now).2
      simp
      exact this
    | expired =>
      have := ih (redeemStep st now).2
      simp
      exact this

/-- A token that may be pruned can no longer be redeemed, so pruning never revives it. -/
theorem prunable_not_redeemable (used : Bool) (now exp : Int) (h : ottPrunable now exp = true) :
    redeemDecision true true used now exp ≠ .ok := by
  intro hOk
  have hLe : now ≤ exp := ((redeem_ok_iff true true used now exp).mp hOk).2.2.2
  have hLt : exp + 60000 < now := of_decide_eq_true h
  omega

/-! ## Sessions -/

theorem session_accept_sound (matched revoked : Bool) (now exp : Int)
    (h : sessionAccepts matched revoked now exp = true) :
    matched = true ∧ revoked = false ∧ now ≤ exp := by
  simp [sessionAccepts] at h
  exact ⟨h.1.1, h.1.2, h.2⟩

theorem revoked_session_never_accepts (matched : Bool) (now exp : Int) :
    sessionAccepts matched true now exp = false := by
  simp [sessionAccepts]

/-- Expiry is permanent: a session rejected for age is rejected at every later time. -/
theorem session_expiry_monotone (matched revoked : Bool) (now later exp : Int)
    (hLater : now ≤ later) (h : sessionAccepts matched revoked later exp = true) :
    sessionAccepts matched revoked now exp = true := by
  have ⟨hm, hr, hle⟩ := session_accept_sound matched revoked later exp h
  simp [sessionAccepts, hm, hr]
  omega

/-- No bearer derived from a one-time token outlives mint time + 15 min + 24 h. -/
theorem session_lifetime_bounded (mintedAt redeemedAt now ttl sttl : Int)
    (hTtl : ttlInRange maxOttTtlMs (some ttl) = true)
    (hSttl : ttlInRange maxSessionTtlMs (some sttl) = true)
    (hRedeem : redeemDecision true true false redeemedAt (mintedAt + ttl) = .ok)
    (hAccept : sessionAccepts true false now (redeemedAt + sttl) = true) :
    now ≤ mintedAt + maxOttTtlMs + maxSessionTtlMs := by
  have h1 := ((redeem_ok_iff true true false redeemedAt (mintedAt + ttl)).mp hRedeem).2.2.2
  have h2 := (session_accept_sound true false now (redeemedAt + sttl) hAccept).2.2
  simp [ttlInRange] at hTtl hSttl
  omega

/-! ## Access decisions -/

theorem request_auth_required_needs_principal (present : Bool)
    (h : requestAuthDecision true present = .ok) : present = true := by
  cases present
  · simp [requestAuthDecision] at h
  · rfl

/-- With auth on, the mint and audit routes open only for a trusted principal holding `auth:mint`. -/
theorem privileged_route_ok_sound (present : Bool) (trust : String) (hasMint : Bool)
    (h : privilegedAuthRouteDecision true present trust hasMint = .ok) :
    present = true ∧ trust = "trusted" ∧ hasMint = true := by
  unfold privilegedAuthRouteDecision at h
  cases present
  · simp at h
  · cases hT : effectiveTrust trust with
    | untrusted => rw [hT] at h; simp [Trust.isTrusted] at h
    | trusted =>
      rw [hT] at h
      cases hasMint
      · simp [Trust.isTrusted] at h
      · exact ⟨rfl, (effectiveTrust_trusted_iff trust).mp hT, rfl⟩

theorem privileged_route_untrusted_forbidden (trust : String) (hasMint : Bool)
    (h : trust ≠ "trusted") :
    privilegedAuthRouteDecision true true trust hasMint = .forbidden := by
  unfold privilegedAuthRouteDecision
  rw [effectiveTrust_unknown_is_untrusted trust h]
  simp [Trust.isTrusted]

end DubVerify
