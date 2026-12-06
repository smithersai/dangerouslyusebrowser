import DubVerify

/-!
# Axiom audit

`scripts/check-lean-hygiene.py` runs this file and fails unless every theorem below depends
only on Lean's three standard axioms (`propext`, `Classical.choice`, `Quot.sound`) or none.
A `sorry` anywhere in a dependency would surface here as `sorryAx`.
-/

open DubVerify

#print axioms effectiveTrust_trusted_iff
#print axioms mint_ok_sound
#print axioms mint_ok_viewer_contributor_untrusted
#print axioms mint_unknown_trust_rejected
#print axioms untrusted_scopes_never_privileged
#print axioms attenuateScopes_subset
#print axioms attenuateScopes_nonempty
#print axioms keptScopes_nodup
#print axioms trusted_scopes_complete
#print axioms redeem_ok_iff
#print axioms redeem_at_most_once
#print axioms prunable_not_redeemable
#print axioms session_expiry_monotone
#print axioms session_lifetime_bounded
#print axioms privileged_route_ok_sound
#print axioms non_loopback_requires_auth
#print axioms boundary_ok_iff
#print axioms foreign_origin_never_ok
#print axioms forbidden_tool_detected
#print axioms forbidden_argument_detected
#print axioms untrusted_pass_iff
#print axioms untrusted_non_mcp_route_blocked
#print axioms untrusted_forbidden_call_never_passes
#print axioms frame_length_bounds
#print axioms timeout_bounds
#print axioms envelope_exactly_one
#print axioms method_name_json_safe
#print axioms transfer_progress
#print axioms tsfn_released_exactly_once
#print axioms failOpen_false_blocks_on_network_fault
#print axioms failOpen_security_monotonicity
#print axioms dialog_always_fails_closed
#print axioms fail_open_only_when_allowed
#print axioms stage_both_subsumes_single_stages
#print axioms persistent_hook_survives_request
#print axioms witness_mint_ok
#print axioms witness_gate
