//// The `canvas` script: the minting policy of every Canvas token (Canvas NFT,
//// state token, Shares) and the spending validator of every Canvas state
//// UTxO. Parameterized by the Protocol settings instance (its policy id and
//// token name), which every action reads as a reference input.
//// See spec/canvas.md and lib/colab/canvas_rules.ak.

use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use colab/canvas_rules.{CanvasMint, OpenCanvas, validate_open}
use colab/settings

validator canvas(settings_policy: PolicyId, settings_token_name: AssetName) {
  mint(redeemer: CanvasMint, own_policy: PolicyId, self: Transaction) {
    // Claim, Cancel and Redeem add redeemers in tickets 04 to 07.
    let OpenCanvas { seed, state_output } = redeemer
    validate_open(
      self,
      own_policy,
      settings.read(self, settings_policy, settings_token_name),
      seed,
      state_output,
    )
  }

  // Claim, Raise price, Cancel, Buy and Redeem arrive in tickets 04 to 07.
  // Until then no state UTxO can be spent.
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    _own_ref: OutputReference,
    _self: Transaction,
  ) {
    fail @"canvas: no spending action yet"
  }

  else(_) {
    fail
  }
}
