// Tests for ticket 04: the Claim rule (canvas_rules.validate_claim), the
// ClaimShares mint rule, and the Claim request rules (colab/requests).

use aiken/collection/list
use aiken/fuzz
use cardano/address.{Address, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Spend, Transaction,
  placeholder,
}
use colab/canvas_rules.{
  CanvasDatum, Claim, ClaimRequest, Open, Sold, canvas_id, nft_name,
  share_allotment, share_name, state_canvas_id, state_name, total_shares,
  validate_claim, validate_claim_mint,
}
use colab/requests.{validate_consume, validate_withdraw}
use colab/settings.{PaymentAsset, ProtocolSettings}

// ----------------------------------------------------------------- fixtures

const own = #"cacacacacacacacacacacacacacacacacacacacacacacacacacacaca"

const other_policy = #"dededededededededededededededededededededededededededede"

const request_hash = #"abababababababababababababababababababababababababababab"

const creator = #"11111111111111111111111111111111111111111111111111111111"

const contributor = #"33333333333333333333333333333333333333333333333333333333"

const stranger = #"22222222222222222222222222222222222222222222222222222222"

const deposit = 2_000_000

fn ada() -> PaymentAsset {
  PaymentAsset { policy_id: "", asset_name: "" }
}

fn protocol() -> ProtocolSettings {
  ProtocolSettings {
    allowed_payment_assets: [ada()],
    max_cap: 30,
    claim_request_deposit: deposit,
    fee_bps: 100,
    fee_address: from_verification_key(stranger),
  }
}

fn id() -> ByteArray {
  canvas_id(
    OutputReference {
      transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
      output_index: 3,
    },
  )
}

fn state_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"0202020202020202020202020202020202020202020202020202020202020202",
    output_index: 0,
  }
}

fn request_ref() -> OutputReference {
  OutputReference { ..state_ref(), output_index: 1 }
}

/// An Open datum after `claims_made` Claims of a cap-`cap` Canvas.
fn open_after(cap: Int, claims_made: Int) -> CanvasDatum {
  open_datum(
    cap,
    claims_made,
    total_shares(cap) - total_shares(cap - claims_made),
    100_000_000,
  )
}

fn open_datum(
  cap: Int,
  claims_made: Int,
  shares_minted: Int,
  asking_price: Int,
) -> CanvasDatum {
  Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price,
    cap,
    claims_made,
    shares_minted,
  }
}

fn identity() -> Assets {
  assets.from_asset(own, nft_name(id()), 1)
    |> assets.add(own, state_name(id()), 1)
}

fn state_output(d: CanvasDatum) -> Output {
  Output {
    address: from_script(own),
    value: assets.from_lovelace(3_000_000) |> assets.merge(identity()),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn claimant_address(key: ByteArray) -> Address {
  from_verification_key(key)
}

fn request(claimant: ByteArray) -> ClaimRequest {
  ClaimRequest {
    canvas_policy: own,
    canvas_id: id(),
    contribution: "bafkreiremixremixremixremixremixremixremixremixremixremix",
    parent: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    claimant: claimant_address(claimant),
  }
}

fn request_input(r: ClaimRequest) -> Input {
  Input {
    output_reference: request_ref(),
    output: Output {
      address: from_script(request_hash),
      value: assets.from_lovelace(deposit),
      datum: InlineDatum(r),
      reference_script: None,
    },
  }
}

fn shares(n: Int) -> Assets {
  assets.from_asset(own, share_name(id()), n)
}

/// A well-formed Claim, for `claimant`, of a cap-`cap` Canvas that has had
/// `claims_made` Claims so far.
fn claim_tx(cap: Int, claims_made: Int, claimant: ByteArray) -> Transaction {
  let before = open_after(cap, claims_made)
  let allotment = share_allotment(cap, claims_made)
  let claim_redeemer: Data = Claim
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: state_ref(), output: state_output(before) },
      request_input(request(claimant)),
    ],
    outputs: [
      state_output(open_after(cap, claims_made + 1)),
      Output {
        address: claimant_address(claimant),
        value: assets.from_lovelace(deposit) |> assets.merge(shares(allotment)),
        datum: NoDatum,
        reference_script: None,
      },
    ],
    mint: shares(allotment),
    extra_signatories: [creator],
    redeemers: [Pair(Spend(state_ref()), claim_redeemer)],
  }
}

fn claim_with(tx: Transaction, cap: Int, claims_made: Int) -> Bool {
  validate_claim(
    tx,
    own,
    protocol(),
    request_hash,
    open_after(cap, claims_made),
    state_ref(),
  )
}

fn claim(cap: Int, claims_made: Int) -> Bool {
  claim_with(claim_tx(cap, claims_made, contributor), cap, claims_made)
}

fn with_outputs(tx: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..tx, outputs }
}

// ------------------------------------------------- the Halving over a run

/// A full run of Claims through the Claim rule: every Claim from the second
/// to the cap-th is accepted and mints exactly 2^(cap-1-claims_made) Shares,
/// the Shares minted come to 2^cap - 1 (the Unclaimed tail is one Share),
/// and one Claim past the cap is refused.
test claims_over_a_full_run_mint_all_but_one_share(
  cap via fuzz.int_between(1, 30),
) {
  let minted = list.foldl(
    list.range(1, cap - 1),
    share_allotment(cap, 0),
    fn(claims_made, minted) {
      let tx = claim_tx(cap, claims_made, contributor)
      expect claim_with(tx, cap, claims_made)
      minted + assets.quantity_of(tx.mint, own, share_name(id()))
    },
  )
  and {
    minted == total_shares(cap) - 1,
    // The one Share left is the Unclaimed tail: no Claim may take it.
    !claim_with(claim_tx(cap, cap - 1, contributor), cap, cap),
  }
}

// ------------------------------------------------- Claim: accept

test second_claim_takes_a_quarter() {
  let tx = claim_tx(10, 1, contributor)
  claim_with(tx, 10, 1) && assets.quantity_of(tx.mint, own, share_name(id())) * 4 == total_shares(
    10,
  )
}

test last_claim_takes_one_share() {
  claim(10, 9) && share_allotment(10, 9) == 1
}

test creator_can_claim_again() {
  claim_with(claim_tx(10, 1, creator), 10, 1)
}

test claim_may_add_lovelace_to_the_state() {
  let tx = claim_tx(10, 2, contributor)
  expect [state, ..rest] = tx.outputs
  claim_with(
    with_outputs(
      tx,
      [
        Output {
          ..state,
          value: assets.merge(state.value, assets.from_lovelace(1_000_000)),
        },
        ..rest
      ],
    ),
    10,
    2,
  )
}

// ------------------------------------------------- Claim: reject

test claim_without_creator_signature_fails() {
  !claim_with(
    Transaction {
      ..claim_tx(10, 1, contributor),
      extra_signatories: [contributor],
    },
    10,
    1,
  )
}

test claim_past_the_cap_fails() {
  !claim_with(claim_tx(10, 9, contributor), 10, 10)
}

test claim_after_sale_fails() {
  !validate_claim(
    claim_tx(10, 1, contributor),
    own,
    protocol(),
    request_hash,
    Sold { payment_asset: ada(), funds_left: 100, shares_left: 1023 },
    state_ref(),
  )
}

test claim_minting_too_many_shares_fails() {
  let tx = claim_tx(10, 1, contributor)
  !claim_with(Transaction { ..tx, mint: shares(share_allotment(10, 0)) }, 10, 1)
}

test claim_minting_too_few_shares_fails() {
  let tx = claim_tx(10, 1, contributor)
  !claim_with(Transaction { ..tx, mint: shares(share_allotment(10, 2)) }, 10, 1)
}

test claim_minting_an_extra_token_fails() {
  let tx = claim_tx(10, 1, contributor)
  !claim_with(
    Transaction { ..tx, mint: tx.mint |> assets.add(own, "extra", 1) },
    10,
    1,
  )
}

test claim_with_datum_not_counting_the_claim_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [_, ..rest] = tx.outputs
  !claim_with(
    with_outputs(tx, [state_output(open_after(10, 1)), ..rest]),
    10,
    1,
  )
}

test claim_raising_shares_minted_wrongly_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [_, ..rest] = tx.outputs
  let wrong = open_datum(10, 2, 512 + 256 + 1, 100_000_000)
  !claim_with(with_outputs(tx, [state_output(wrong), ..rest]), 10, 1)
}

test claim_changing_the_price_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [_, ..rest] = tx.outputs
  let cheaper = open_datum(10, 2, 512 + 256, 1)
  !claim_with(with_outputs(tx, [state_output(cheaper), ..rest]), 10, 1)
}

test claim_taking_the_nft_out_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state, ..rest] = tx.outputs
  !claim_with(
    with_outputs(
      tx,
      [
        Output {
          ..state,
          value: assets.from_lovelace(3_000_000)
            |> assets.add(own, state_name(id()), 1),
        },
        ..rest
      ],
    ),
    10,
    1,
  )
}

test claim_moving_the_state_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state, ..rest] = tx.outputs
  !claim_with(
    with_outputs(
      tx,
      [Output { ..state, address: from_verification_key(creator) }, ..rest],
    ),
    10,
    1,
  )
}

test claim_taking_lovelace_from_the_state_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state, ..rest] = tx.outputs
  !claim_with(
    with_outputs(
      tx,
      [
        Output {
          ..state,
          value: assets.from_lovelace(2_000_000) |> assets.merge(identity()),
        },
        ..rest
      ],
    ),
    10,
    1,
  )
}

test claim_shares_to_someone_else_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state, payout] = tx.outputs
  !claim_with(
    with_outputs(
      tx,
      [state, Output { ..payout, address: from_verification_key(creator) }],
    ),
    10,
    1,
  )
}

test claim_without_request_fails() fail {
  let tx = claim_tx(10, 1, contributor)
  expect [state_input, _] = tx.inputs
  claim_with(Transaction { ..tx, inputs: [state_input] }, 10, 1)
}

test claim_with_two_requests_fails() fail {
  let tx = claim_tx(10, 1, contributor)
  let second = Input {
    ..request_input(request(contributor)),
    output_reference: OutputReference { ..request_ref(), output_index: 2 },
  }
  claim_with(Transaction { ..tx, inputs: list.push(tx.inputs, second) }, 10, 1)
}

test claim_with_request_for_another_canvas_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state_input, _] = tx.inputs
  let elsewhere = ClaimRequest { ..request(contributor), canvas_id: #"00" }
  !claim_with(
    Transaction { ..tx, inputs: [state_input, request_input(elsewhere)] },
    10,
    1,
  )
}

test claim_with_request_for_another_policy_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state_input, _] = tx.inputs
  let elsewhere = ClaimRequest {
    ..request(contributor),
    canvas_policy: other_policy,
  }
  !claim_with(
    Transaction { ..tx, inputs: [state_input, request_input(elsewhere)] },
    10,
    1,
  )
}

test claim_with_request_below_the_deposit_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state_input, req] = tx.inputs
  let cheap = Input {
    ..req,
    output: Output { ..req.output, value: assets.from_lovelace(deposit - 1) },
  }
  !claim_with(Transaction { ..tx, inputs: [state_input, cheap] }, 10, 1)
}

test claim_with_fake_request_at_a_key_address_fails() fail {
  let tx = claim_tx(10, 1, contributor)
  expect [state_input, req] = tx.inputs
  let fake = Input {
    ..req,
    output: Output { ..req.output, address: from_verification_key(creator) },
  }
  claim_with(Transaction { ..tx, inputs: [state_input, fake] }, 10, 1)
}

// ------------------------------------------------- ClaimShares mint

test claim_mint_needs_a_claim_spend() {
  validate_claim_mint(claim_tx(10, 1, contributor), own)
}

test claim_mint_without_canvas_spend_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [_, req] = tx.inputs
  !validate_claim_mint(Transaction { ..tx, inputs: [req] }, own)
}

test claim_mint_with_other_spend_redeemer_fails() {
  let other: Data = 7
  !validate_claim_mint(
    Transaction {
      ..claim_tx(10, 1, contributor),
      redeemers: [Pair(Spend(state_ref()), other)],
    },
    own,
  )
}

test state_canvas_id_reads_the_state_token() {
  state_canvas_id(state_output(open_after(4, 1)).value, own) == id()
}

// ------------------------------------------------- Claim requests

test withdraw_by_claimant_succeeds() {
  validate_withdraw(
    Transaction { ..placeholder, extra_signatories: [contributor] },
    request(contributor),
  )
}

test withdraw_by_anyone_else_fails() {
  !validate_withdraw(
    Transaction { ..placeholder, extra_signatories: [creator, stranger] },
    request(contributor),
  )
}

test withdraw_to_script_claimant_fails() {
  !validate_withdraw(
    Transaction { ..placeholder, extra_signatories: [contributor] },
    ClaimRequest { ..request(contributor), claimant: from_script(contributor) },
  )
}

test consume_in_a_claim_succeeds() {
  validate_consume(
    claim_tx(10, 1, contributor),
    request(contributor),
    request_ref(),
  )
}

test consume_without_minting_shares_fails() {
  !validate_consume(
    Transaction { ..claim_tx(10, 1, contributor), mint: assets.zero },
    request(contributor),
    request_ref(),
  )
}

test consume_minting_another_canvas_shares_fails() {
  !validate_consume(
    Transaction {
      ..claim_tx(10, 1, contributor),
      mint: assets.from_asset(other_policy, share_name(id()), 256),
    },
    request(contributor),
    request_ref(),
  )
}

test consume_without_refund_fails() {
  let tx = claim_tx(10, 1, contributor)
  expect [state, payout] = tx.outputs
  !validate_consume(
    with_outputs(
      tx,
      [
        state,
        Output {
          ..payout,
          value: assets.from_lovelace(deposit - 1)
            |> assets.merge(shares(256)),
        },
      ],
    ),
    request(contributor),
    request_ref(),
  )
}

test consume_with_two_requests_fails() {
  let tx = claim_tx(10, 1, contributor)
  let second = Input {
    ..request_input(request(contributor)),
    output_reference: OutputReference { ..request_ref(), output_index: 2 },
  }
  !validate_consume(
    Transaction { ..tx, inputs: list.push(tx.inputs, second) },
    request(contributor),
    request_ref(),
  )
}
