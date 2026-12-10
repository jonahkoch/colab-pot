//// The `claim_request` script: holds Claim requests (a Contributor's deposit
//// and the Contribution it is for) until the claimant withdraws one or the
//// Creator approves it with a Claim. Not parameterized: one address for every
//// Canvas, so the `canvas` script can name it.
//// See spec/canvas.md and lib/colab/requests.ak.

use cardano/transaction.{OutputReference, Transaction}
use colab/canvas_rules.{ClaimRequest}
use colab/requests.{Consume, RequestAction, Withdraw}

validator claim_request {
  spend(
    datum: Option<ClaimRequest>,
    redeemer: RequestAction,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(request) = datum
    when redeemer is {
      Withdraw -> requests.validate_withdraw(self, request)
      Consume -> requests.validate_consume(self, request, own_ref)
    }
  }

  else(_) {
    fail
  }
}
