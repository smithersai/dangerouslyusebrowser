import DubVerify.Auth
import DubVerify.Http
import DubVerify.Dispatch
import DubVerify.Bridge
import DubVerify.Callbacks

/-!
# Non-vacuity witnesses

Each theorem above with hypotheses is only meaningful if those hypotheses can hold. These
witnesses construct concrete inputs that satisfy them, so no theorem is vacuously true.
-/

namespace DubVerify

/-- A mint request can be accepted. -/
theorem witness_mint_ok :
    mintDecision 12 (some .sandbox) .omitted (some 120000) (some 3600000) true = .ok := by decide

/-- A mint request can be rejected for each documented reason. -/
theorem witness_mint_rejections :
    mintDecision 0 (some .sandbox) .omitted (some 120000) (some 3600000) true = .badPrincipal ∧
    mintDecision 5 none .omitted (some 120000) (some 3600000) true = .badRole ∧
    mintDecision 5 (some .agent) .unknown (some 120000) (some 3600000) true = .badTrust ∧
    mintDecision 5 (some .viewer) (.known .trusted) (some 120000) (some 3600000) true = .roleTrustConflict ∧
    mintDecision 5 (some .agent) .omitted (some 999) (some 3600000) true = .badTtl ∧
    mintDecision 5 (some .agent) .omitted none (some 3600000) true = .badTtl ∧
    mintDecision 5 (some .agent) .omitted (some 1000) (some 86400001) true = .badSessionTtl ∧
    mintDecision 5 (some .agent) .omitted (some 1000) (some 1000) false = .badScope := by decide

/-- Attenuation really removes privileged scopes and really keeps unprivileged ones. -/
theorem witness_attenuation :
    attenuateScopes .untrusted [.mcpAdmin, .mcpRead, .cacheWrite, .mcpRead, .mcpWrite] = [.mcpRead, .mcpWrite] ∧
    attenuateScopes .untrusted [.mcpAdmin, .authMint] = [.mcpRead] ∧
    attenuateScopes .trusted [.mcpAdmin, .authMint, .mcpAdmin] = [.mcpAdmin, .authMint] := by decide

/-- A token redeems once, then replays; an expired token is consumed. -/
theorem witness_redeem_sequence :
    redeemMany { used := false, expiresAtMs := 100 } [50, 60, 200] = [.ok, .replay, .replay] ∧
    redeemMany { used := false, expiresAtMs := 100 } [101, 50] = [.expired, .replay] := by decide

/-- A session can be accepted, and the lifetime bound is reachable at its edge. -/
theorem witness_session :
    sessionAccepts true false 10 10 = true ∧ sessionAccepts true false 11 10 = false ∧
    sessionAccepts true false (0 + maxOttTtlMs + maxSessionTtlMs) (maxOttTtlMs + maxSessionTtlMs) = true := by
  decide

/-- The boundary can pass, and can reject for each reason. -/
theorem witness_boundary :
    boundaryDecision ["127.0.0.1:7777"] (some "127.0.0.1:7777") false none = .ok ∧
    boundaryDecision ["127.0.0.1:7777"] (some "127.0.0.1:7777") true (some "127.0.0.1:7777") = .ok ∧
    boundaryDecision ["127.0.0.1:7777"] (some "evil.example") false none = .hostDenied ∧
    boundaryDecision ["127.0.0.1:7777"] (some "127.0.0.1:7777") true (some "evil.example") = .originDenied := by
  simp [boundaryDecision]

/-- The gate can pass a non-trusted principal, and can block for each reason. -/
theorem witness_gate :
    untrustedGateDecision true "untrusted" ['/', 'm', 'c', 'p']
      [{ method := "tools/list", name := none, argumentKeys := [] }] = .pass ∧
    untrustedGateDecision true "untrusted" ['/', 'q', 'u', 'i', 't'] [] = .route ∧
    untrustedGateDecision true "untrusted" ['/', 'm', 'c', 'p']
      [ { method := "tools/list", name := none, argumentKeys := [] }
      , { method := "tools/call", name := some "quit", argumentKeys := [] } ] = .tool 1 "quit" := by
  refine ⟨?_, ?_, ?_⟩
  · have hPath : isMcpPath ['/', 'm', 'c', 'p'] = true := by decide
    simp [untrustedGateDecision, effectiveTrust, Trust.isTrusted, hPath, firstForbidden, forbiddenToolCall]
  · have hPath : isMcpPath ['/', 'q', 'u', 'i', 't'] = false := by decide
    simp [untrustedGateDecision, effectiveTrust, Trust.isTrusted, hPath]
  · have hPath : isMcpPath ['/', 'm', 'c', 'p'] = true := by decide
    simp [untrustedGateDecision, effectiveTrust, Trust.isTrusted, hPath, firstForbidden, forbiddenToolCall,
      untrustedForbiddenTools]

/-- Frame, timeout and method-name predicates each accept and reject something. -/
theorem witness_bridge :
    frameLengthValid 1 = true ∧ frameLengthValid maxFrameBytes = true ∧
    frameLengthValid (maxFrameBytes + 1) = false ∧
    timeoutValid 1 = true ∧ timeoutValid 300000 = true ∧ timeoutValid 300001 = false ∧ timeoutValid 0 = false ∧
    nativeMethodNameValid [98, 114, 111, 119, 115, 101, 114, 46, 105, 110, 102, 111] = true ∧
    nativeMethodNameValid [98, 34] = false ∧ nativeMethodNameValid [46, 97] = false := by decide

/-- Fault fallbacks cover every outcome. -/
theorem witness_fallbacks :
    faultFallback .netRequest .no = .block ∧ faultFallback .netResponse .undefined = .continuePass ∧
    faultFallback .dialog .yes = .dialogDeny ∧ faultFallback .pageExposed .no = .exposedError ∧
    faultFallback .wsMessage .no = .continuePass := by decide

end DubVerify
