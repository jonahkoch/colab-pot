//// coLab Pot Claim requests: a Contributor asks the Creator for a Claim by
//// locking the Claim request deposit at the `claim_request` script with this
//// datum (`canvas_rules.ClaimRequest`). The Creator approves it with a Claim on the Canvas (see
//// `colab/canvas_rules.validate_claim`), which consumes the request and pays
//// the deposit back; until then the claimant can withdraw it.
//// The `claim_request` validator (validators/claim_request.ak) is a thin
//// wrapper over this module. See spec/canvas.md.
////
//// (The module can't be named `claim_request`: it would clash with the
//// validator of that name.)

use aiken/collection/list
use cardano/address.{Script, VerificationKey}
use cardano/assets
use cardano/transaction.{OutputReference, Transaction}
use colab/canvas_rules.{ClaimRequest, share_name}

/// Redeemer of the `claim_request` script.
pub type RequestAction {
  /// The claimant takes the request (and its deposit) back.
  Withdraw
  /// The Creator approved it: a Claim on the Canvas consumes it.
  Consume
}

/// The Withdraw rule: the claimant's payment key signs. A claimant at a
/// script address can't withdraw (the off-chain builder never makes one).
pub fn validate_withdraw(self: Transaction, request: ClaimRequest) -> Bool {
  when request.claimant.payment_credential is {
    VerificationKey(key) -> list.has(self.extra_signatories, key)
    Script(_) -> False
  }
}

/// The Consume rule. The transaction must:
/// - spend no other input at this script (one request per transaction, so
///   one refund output can't be counted for two requests);
/// - mint Shares of the request's Canvas, which only a Claim of that Canvas
///   can do (the `canvas` script checks the rest of the Claim);
/// - pay the claimant at least the lovelace this request holds (the deposit).
pub fn validate_consume(
  self: Transaction,
  request: ClaimRequest,
  own_ref: OutputReference,
) -> Bool {
  let Transaction { inputs, outputs, mint, .. } = self
  expect Some(own_input) = transaction.find_input(inputs, own_ref)
  let own_credential = own_input.output.address.payment_credential
  let deposit = assets.lovelace_of(own_input.output.value)
  and {
    list.count(
      inputs,
      fn(input) { input.output.address.payment_credential == own_credential },
    ) == 1,
    assets.quantity_of(
      mint,
      request.canvas_policy,
      share_name(request.canvas_id),
    ) > 0,
    list.any(
      outputs,
      fn(output) {
        output.address == request.claimant && assets.lovelace_of(output.value) >= deposit
      },
    ),
  }
}
