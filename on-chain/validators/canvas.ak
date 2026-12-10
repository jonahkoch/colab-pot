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
  Buy, Cancel, CancelCanvas, CanvasDatum, CanvasMint, CanvasSpend, Claim,
  ClaimShares, OpenCanvas, RaisePrice, Redeem, RedeemShares, validate_buy,
  validate_cancel_mint, validate_cancel_spend, validate_claim,
  validate_claim_mint, validate_open, validate_raise_price, validate_redeem,
  validate_redeem_mint,
}
use colab/settings

validator canvas(
  settings_policy: PolicyId,
  settings_token_name: AssetName,
  claim_request_hash: ByteArray,
) {
  mint(redeemer: CanvasMint, own_policy: PolicyId, self: Transaction) {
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
      CancelCanvas { canvas_id } ->
        validate_cancel_mint(self, own_policy, canvas_id)
      RedeemShares { canvas_id } ->
        validate_redeem_mint(self, own_policy, canvas_id)
    }
  }

  spend(
    datum: Option<CanvasDatum>,
    redeemer: CanvasSpend,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    when redeemer is {
      Claim -> {
        expect Some(datum) = datum
        expect Some(own_input) = transaction.find_input(self.inputs, own_ref)
        expect Script(own_policy) = own_input.output.address.payment_credential
        validate_claim(
          self,
          own_policy,
          settings.read(self, settings_policy, settings_token_name),
          claim_request_hash,
          datum,
          own_ref,
        )
      }
      RaisePrice { new_price, state_output } ->
        validate_raise_price(self, own_ref, new_price, state_output)
      Cancel -> validate_cancel_spend(self, own_ref)
      Buy { vault_output } ->
        validate_buy(
          self,
          own_ref,
          settings.read(self, settings_policy, settings_token_name),
          vault_output,
        )
      Redeem { vault_output } -> validate_redeem(self, own_ref, vault_output)
    }
  }

  else(_) {
    fail
  }
}
