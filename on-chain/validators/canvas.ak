//// The `canvas` script: the minting policy of every Canvas token (Canvas NFT,
//// state token, Shares) and the spending validator of every Canvas state
//// UTxO. Parameterized by the Protocol settings instance (its policy id and
//// token name), which every action reads as a reference input, and by the
//// hash of the `claim_request` script whose requests a Claim consumes.
//// See spec/canvas.md and lib/colab/canvas_rules.ak.

use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use colab/canvas_rules.{
  CanvasDatum, CanvasMint, CanvasSpend, Claim, ClaimShares, OpenCanvas,
  validate_claim, validate_claim_mint, validate_open,
}
use colab/settings

validator canvas(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  claim_request_hash: ByteArray,
) {
  mint(redeemer: CanvasMint, own_policy: PolicyId, self: Transaction) {
    // Cancel and Redeem add redeemers in tickets 05 and 07.
    when redeemer is {
      OpenCanvas { seed, state_output } ->
        validate_open(
          self,
          own_policy,
          settings.read(self, settings_policy, settings_token_name),
          seed,
          state_output,
        )
      ClaimShares -> validate_claim_mint(self, own_policy)
    }
  }

  // Raise price, Cancel, Buy and Redeem arrive in tickets 05 to 07, each as
  // its own branch of this match.
  spend(
    datum: Option<CanvasDatum>,
    redeemer: CanvasSpend,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(datum) = datum
    expect Some(own_input) = transaction.find_input(self.inputs, own_ref)
    expect Script(own_policy) = own_input.output.address.payment_credential
    when redeemer is {
      Claim ->
        validate_claim(
          self,
          own_policy,
          settings.read(self, settings_policy, settings_token_name),
          claim_request_hash,
          datum,
          own_ref,
        )
    }
  }

  else(_) {
    fail
  }
}
