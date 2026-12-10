//// Accept / reject tests for Raise price and Cancel (ticket 05).
//// Kept apart from canvas_rules.test.ak so tickets 04 to 07 can extend the
//// Canvas tests without touching each other's fixtures.

use aiken/fuzz
use cardano/address.{from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use colab/canvas_rules.{
  CanvasDatum, Open, Sold, canvas_id, nft_name, share_allotment, share_name,
  state_name, validate_cancel_mint, validate_cancel_spend, validate_raise_price,
}
use colab/settings.{PaymentAsset}

// ----------------------------------------------------------------- fixtures

const own = #"cacacacacacacacacacacacacacacacacacacacacacacacacacacaca"

const creator = #"11111111111111111111111111111111111111111111111111111111"

const stranger = #"22222222222222222222222222222222222222222222222222222222"

const price = 100_000_000

fn ada() -> PaymentAsset {
  PaymentAsset { policy_id: "", asset_name: "" }
}

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
    output_index: 3,
  }
}

fn other_seed() -> OutputReference {
  OutputReference { ..seed(), output_index: 4 }
}

/// Where the state UTxO sits.
fn state_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"0202020202020202020202020202020202020202020202020202020202020202",
    output_index: 0,
  }
}

fn other_state_ref() -> OutputReference {
  OutputReference { ..state_ref(), output_index: 1 }
}

fn id() -> ByteArray {
  canvas_id(seed())
}

/// A Canvas with cap 4 after two Claims: 8 + 4 = 12 Shares minted.
fn open_with(asking_price: Int) -> CanvasDatum {
  Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price,
    cap: 4,
    claims_made: 2,
    shares_minted: share_allotment(4, 0) + share_allotment(4, 1),
  }
}

fn identity_of(canvas: ByteArray) -> Assets {
  assets.from_asset(own, nft_name(canvas), 1)
    |> assets.add(own, state_name(canvas), 1)
}

fn state_of(canvas: ByteArray, d: CanvasDatum) -> Output {
  Output {
    address: from_script(own),
    value: assets.from_lovelace(3_000_000) |> assets.merge(identity_of(canvas)),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn state(d: CanvasDatum) -> Output {
  state_of(id(), d)
}

fn wallet_input(shares: Int) -> Input {
  Input {
    output_reference: seed(),
    output: Output {
      address: from_verification_key(creator),
      value: assets.from_lovelace(10_000_000)
        |> assets.add(own, share_name(id()), shares),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

// ------------------------------------------------------------- Raise price

fn raise_tx(new_price: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: state_ref(), output: state(open_with(price)) },
    ],
    outputs: [state(open_with(new_price))],
    extra_signatories: [creator],
  }
}

fn raise(tx: Transaction, new_price: Int) -> Bool {
  validate_raise_price(tx, state_ref(), new_price, 0)
}

test raise_price_succeeds() {
  raise(raise_tx(150_000_000), 150_000_000)
}

test raise_to_same_price_succeeds() {
  raise(raise_tx(price), price)
}

test raise_by_any_amount_succeeds(extra via fuzz.int_between(0, 1_000_000_000)) {
  raise(raise_tx(price + extra), price + extra)
}

test lowering_price_fails() {
  !raise(raise_tx(price - 1), price - 1)
}

test lowering_price_by_any_amount_fails(cut via fuzz.int_between(1, 99_999_999)) {
  !raise(raise_tx(price - cut), price - cut)
}

test raise_without_creator_signature_fails() {
  !raise(
    Transaction { ..raise_tx(200_000_000), extra_signatories: [stranger] },
    200_000_000,
  )
}

test raise_with_datum_price_other_than_redeemer_fails() {
  // The redeemer says 200 but the new datum keeps 150.
  !raise(raise_tx(150_000_000), 200_000_000)
}

test raise_changing_another_field_fails() {
  let tampered = Open {
    creator: stranger,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price: 200_000_000,
    cap: 4,
    claims_made: 2,
    shares_minted: 12,
  }
  !raise(
    Transaction { ..raise_tx(200_000_000), outputs: [state(tampered)] },
    200_000_000,
  )
}

test raise_adding_claims_fails() {
  let more_claims = Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price: 200_000_000,
    cap: 4,
    claims_made: 3,
    shares_minted: 14,
  }
  !raise(
    Transaction { ..raise_tx(200_000_000), outputs: [state(more_claims)] },
    200_000_000,
  )
}

test raise_taking_the_nft_out_fails() {
  let out = state(open_with(200_000_000))
  let without_nft = Output {
    ..out,
    value: assets.add(out.value, own, nft_name(id()), -1),
  }
  !raise(
    Transaction { ..raise_tx(200_000_000), outputs: [without_nft] },
    200_000_000,
  )
}

test raise_to_another_address_fails() {
  let out = Output {
    ..state(open_with(200_000_000)),
    address: from_verification_key(creator),
  }
  !raise(Transaction { ..raise_tx(200_000_000), outputs: [out] }, 200_000_000)
}

test raise_taking_ada_out_fails() {
  let out = state(open_with(200_000_000))
  let less_ada = Output {
    ..out,
    value: assets.add(out.value, "", "", -1_000_000),
  }
  !raise(
    Transaction { ..raise_tx(200_000_000), outputs: [less_ada] },
    200_000_000,
  )
}

test raise_while_burning_shares_fails() {
  !raise(
    Transaction {
      ..raise_tx(200_000_000),
      mint: assets.from_asset(own, share_name(id()), -1),
    },
    200_000_000,
  )
}

test raise_after_sale_fails() fail {
  let sold = Sold { payment_asset: ada(), funds_left: price, shares_left: 12 }
  raise(
    Transaction {
      ..raise_tx(200_000_000),
      inputs: [Input { output_reference: state_ref(), output: state(sold) }],
    },
    200_000_000,
  )
}

test two_raises_sharing_one_output_fail() {
  // Two Canvases raise price, but only the first one's state continues.
  let other = canvas_id(other_seed())
  let tx = Transaction {
    ..raise_tx(200_000_000),
    inputs: [
      Input { output_reference: state_ref(), output: state(open_with(price)) },
      Input {
        output_reference: other_state_ref(),
        output: state_of(other, open_with(price)),
      },
    ],
    outputs: [state(open_with(200_000_000))],
  }
  and {
    raise(tx, 200_000_000),
    !validate_raise_price(tx, other_state_ref(), 200_000_000, 0),
  }
}

// ------------------------------------------------------------------ Cancel

fn burn(shares: Int) -> Assets {
  assets.from_asset(own, nft_name(id()), -1)
    |> assets.add(own, state_name(id()), -1)
    |> assets.add(own, share_name(id()), -shares)
}

/// The Creator, holding every Share, cancels the Canvas.
fn cancel_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: state_ref(), output: state(open_with(price)) },
      wallet_input(12),
    ],
    outputs: [],
    mint: burn(12),
    extra_signatories: [creator],
  }
}

fn cancel(tx: Transaction) -> Bool {
  and {
    validate_cancel_spend(tx, state_ref()),
    validate_cancel_mint(tx, own, id()),
  }
}

test cancel_succeeds() {
  cancel(cancel_tx())
}

test cancel_right_after_open_succeeds() {
  let fresh = Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price: price,
    cap: 30,
    claims_made: 1,
    shares_minted: share_allotment(30, 0),
  }
  cancel(
    Transaction {
      ..cancel_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: state(fresh) },
        wallet_input(share_allotment(30, 0)),
      ],
      mint: burn(share_allotment(30, 0)),
    },
  )
}

test cancel_with_a_share_missing_fails() {
  !validate_cancel_mint(
    Transaction { ..cancel_tx(), mint: burn(11) },
    own,
    id(),
  )
}

test cancel_burning_too_many_shares_fails() {
  !validate_cancel_mint(
    Transaction { ..cancel_tx(), mint: burn(13) },
    own,
    id(),
  )
}

test cancel_keeping_the_nft_fails() {
  let keep_nft = burn(12) |> assets.add(own, nft_name(id()), 1)
  and {
    !validate_cancel_mint(
      Transaction { ..cancel_tx(), mint: keep_nft },
      own,
      id(),
    ),
    !validate_cancel_spend(
      Transaction { ..cancel_tx(), mint: keep_nft },
      state_ref(),
    ),
  }
}

test cancel_without_burning_fails() {
  !validate_cancel_spend(
    Transaction { ..cancel_tx(), mint: assets.zero },
    state_ref(),
  )
}

test cancel_without_creator_signature_fails() {
  let tx = Transaction { ..cancel_tx(), extra_signatories: [stranger] }
  and {
    !validate_cancel_spend(tx, state_ref()),
    !validate_cancel_mint(tx, own, id()),
  }
}

test cancel_burning_another_canvas_too_fails() {
  let other = canvas_id(other_seed())
  let extra = burn(12) |> assets.add(own, share_name(other), -1)
  !validate_cancel_mint(Transaction { ..cancel_tx(), mint: extra }, own, id())
}

test cancel_mint_without_state_input_fails() fail {
  validate_cancel_mint(
    Transaction { ..cancel_tx(), inputs: [wallet_input(12)] },
    own,
    id(),
  )
}

test cancel_after_sale_fails() fail {
  let sold = Sold { payment_asset: ada(), funds_left: price, shares_left: 12 }
  validate_cancel_spend(
    Transaction {
      ..cancel_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: state(sold) },
        wallet_input(12),
      ],
    },
    state_ref(),
  )
}

test cancel_mint_after_sale_fails() fail {
  let sold = Sold { payment_asset: ada(), funds_left: price, shares_left: 12 }
  validate_cancel_mint(
    Transaction {
      ..cancel_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: state(sold) },
        wallet_input(12),
      ],
    },
    own,
    id(),
  )
}

test cancel_from_a_fake_state_utxo_fails() {
  // A state token can only sit at the script, but if one were elsewhere the
  // mint would still refuse it.
  let fake = Output {
    ..state(open_with(price)),
    address: from_verification_key(creator),
  }
  !validate_cancel_mint(
    Transaction {
      ..cancel_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: fake },
        wallet_input(12),
      ],
    },
    own,
    id(),
  )
}
