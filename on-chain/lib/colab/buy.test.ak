//// Accept / reject tests for Buy and Buyout (ticket 06): canvas_rules.validate_buy.

use aiken/collection/list
use aiken/fuzz
use cardano/address.{from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use colab/canvas_rules.{
  CanvasDatum, Open, Sold, canvas_id, nft_name, sale_fee, share_allotment,
  state_name, validate_buy,
}
use colab/settings.{PaymentAsset, ProtocolSettings}

// ----------------------------------------------------------------- fixtures

const own = #"cacacacacacacacacacacacacacacacacacacacacacacacacacacaca"

const usd_policy = #"31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66"

const creator = #"11111111111111111111111111111111111111111111111111111111"

const buyer = #"22222222222222222222222222222222222222222222222222222222"

const treasury = #"44444444444444444444444444444444444444444444444444444444"

const price = 100_000_000

/// 1% of `price`.
const fee = 1_000_000

const shares_minted = 12

fn ada() -> PaymentAsset {
  PaymentAsset { policy_id: "", asset_name: "" }
}

fn usd() -> PaymentAsset {
  PaymentAsset { policy_id: usd_policy, asset_name: "USDCx" }
}

fn protocol_with(fee_bps: Int) -> ProtocolSettings {
  ProtocolSettings {
    allowed_payment_assets: [ada(), usd()],
    max_cap: 30,
    claim_request_deposit: 2_000_000,
    fee_bps,
    fee_address: from_verification_key(treasury),
  }
}

fn protocol() -> ProtocolSettings {
  protocol_with(100)
}

fn seed_of(index: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
    output_index: index,
  }
}

fn id() -> ByteArray {
  canvas_id(seed_of(3))
}

fn other_id() -> ByteArray {
  canvas_id(seed_of(4))
}

fn state_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"0202020202020202020202020202020202020202020202020202020202020202",
    output_index: 0,
  }
}

fn other_state_ref() -> OutputReference {
  OutputReference { ..state_ref(), output_index: 1 }
}

/// A Canvas with cap 4 after two Claims: 8 + 4 = 12 Shares minted.
fn open_in(asset: PaymentAsset, asking_price: Int) -> CanvasDatum {
  Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: asset,
    asking_price,
    cap: 4,
    claims_made: 2,
    shares_minted: share_allotment(4, 0) + share_allotment(4, 1),
  }
}

fn open() -> CanvasDatum {
  open_in(ada(), price)
}

fn sold_in(asset: PaymentAsset, funds: Int) -> CanvasDatum {
  Sold { payment_asset: asset, funds_left: funds, shares_left: shares_minted }
}

fn sold() -> CanvasDatum {
  sold_in(ada(), price - fee)
}

fn state_of(canvas: ByteArray, d: CanvasDatum) -> Output {
  Output {
    address: from_script(own),
    value: assets.from_lovelace(3_000_000)
      |> assets.add(own, nft_name(canvas), 1)
      |> assets.add(own, state_name(canvas), 1),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn vault_of(canvas: ByteArray, value: Assets, d: CanvasDatum) -> Output {
  Output {
    address: from_script(own),
    value: value |> assets.add(own, state_name(canvas), 1),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

/// The ADA Vault: 3 ADA plus the funds, the state token, the `Sold` datum.
fn vault() -> Output {
  vault_of(id(), assets.from_lovelace(3_000_000 + price - fee), sold())
}

fn fee_output(canvas: ByteArray, value: Assets) -> Output {
  let tag: Data = canvas
  Output {
    address: from_verification_key(treasury),
    value,
    datum: InlineDatum(tag),
    reference_script: None,
  }
}

/// Where the Buyer takes the Canvas NFT.
fn buyer_output(canvas: ByteArray) -> Output {
  Output {
    address: from_verification_key(buyer),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(own, nft_name(canvas), 1),
    datum: NoDatum,
    reference_script: None,
  }
}

fn buy_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: state_ref(), output: state_of(id(), open()) },
    ],
    outputs: [
      vault(),
      fee_output(id(), assets.from_lovelace(fee)),
      buyer_output(id()),
    ],
    extra_signatories: [buyer],
  }
}

fn buy(tx: Transaction) -> Bool {
  validate_buy(tx, state_ref(), protocol(), 0)
}

fn with_outputs(tx: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..tx, outputs }
}

// ----------------------------------------------------------------- the fee

test fee_is_one_percent() {
  sale_fee(price, 100) == fee
}

test fee_rounds_down() {
  sale_fee(199, 100) == 1 && sale_fee(99, 100) == 0
}

test fee_never_exceeds_price(p via fuzz.int_between(1, 1_000_000_000_000)) {
  list.all(
    [0, 1, 100, 250, 9_999, 10_000],
    fn(bps) {
      let f = sale_fee(p, bps)
      f >= 0 && f <= p
    },
  )
}

// ----------------------------------------------------------------- accepted

test buy_succeeds() {
  buy(buy_tx())
}

test buyout_by_the_creator_succeeds() {
  buy(
    Transaction {
      ..buy_tx(),
      outputs: [
        vault(),
        fee_output(id(), assets.from_lovelace(fee)),
        Output { ..buyer_output(id()), address: from_verification_key(creator) },
      ],
      extra_signatories: [creator],
    },
  )
}

test buy_without_any_signature_succeeds() {
  buy(Transaction { ..buy_tx(), extra_signatories: [] })
}

test buy_paying_more_fee_succeeds() {
  buy(
    with_outputs(
      buy_tx(),
      [vault(), fee_output(id(), assets.from_lovelace(fee + 5_000_000))],
    ),
  )
}

test buy_with_zero_fee_needs_no_fee_output() {
  validate_buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price),
          sold_in(ada(), price),
        ),
      ],
    ),
    state_ref(),
    protocol_with(0),
    0,
  )
}

test buy_in_a_stablecoin_succeeds() {
  let datum = open_in(usd(), price)
  validate_buy(
    Transaction {
      ..buy_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: state_of(id(), datum) },
      ],
      outputs: [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000)
            |> assets.add(usd_policy, "USDCx", price - fee),
          sold_in(usd(), price - fee),
        ),
        fee_output(
          id(),
          assets.from_lovelace(1_500_000)
            |> assets.add(usd_policy, "USDCx", fee),
        ),
      ],
    },
    state_ref(),
    protocol(),
    0,
  )
}

test buy_at_any_price_succeeds(p via fuzz.int_between(1, 1_000_000_000_000)) {
  let f = sale_fee(p, 100)
  validate_buy(
    Transaction {
      ..buy_tx(),
      inputs: [
        Input {
          output_reference: state_ref(),
          output: state_of(id(), open_in(ada(), p)),
        },
      ],
      outputs: [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + p - f),
          sold_in(ada(), p - f),
        ),
        fee_output(id(), assets.from_lovelace(f)),
      ],
    },
    state_ref(),
    protocol(),
    0,
  )
}

// ----------------------------------------------------------------- rejected

test buy_paying_less_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price - fee - 1),
          sold(),
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_paying_less_by_any_amount_fails(
  cut via fuzz.int_between(1, 99_000_000),
) {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price - fee - cut),
          sold(),
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_recording_less_funds_than_paid_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price - fee),
          sold_in(ada(), 1),
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_skipping_the_fee_fails() {
  !buy(with_outputs(buy_tx(), [vault()]))
}

test buy_paying_too_little_fee_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [vault(), fee_output(id(), assets.from_lovelace(fee - 1))],
    ),
  )
}

test buy_paying_the_fee_elsewhere_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault(),
        Output {
          ..fee_output(id(), assets.from_lovelace(fee)),
          address: from_verification_key(buyer),
        },
      ],
    ),
  )
}

test buy_fee_tagged_for_another_canvas_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [vault(), fee_output(other_id(), assets.from_lovelace(fee))],
    ),
  )
}

test buy_paying_in_the_wrong_asset_fails() {
  let datum = open_in(usd(), price)
  !validate_buy(
    Transaction {
      ..buy_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: state_of(id(), datum) },
      ],
      outputs: [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price - fee),
          sold_in(usd(), price - fee),
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    },
    state_ref(),
    protocol(),
    0,
  )
}

test buy_paying_fee_in_the_wrong_asset_fails() {
  let datum = open_in(usd(), price)
  !validate_buy(
    Transaction {
      ..buy_tx(),
      inputs: [
        Input { output_reference: state_ref(), output: state_of(id(), datum) },
      ],
      outputs: [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000)
            |> assets.add(usd_policy, "USDCx", price - fee),
          sold_in(usd(), price - fee),
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    },
    state_ref(),
    protocol(),
    0,
  )
}

test buy_keeping_the_nft_in_the_vault_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price - fee)
            |> assets.add(own, nft_name(id()), 1),
          sold(),
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_burning_the_nft_fails() {
  !buy(
    Transaction { ..buy_tx(), mint: assets.from_asset(own, nft_name(id()), -1) },
  )
}

test buy_leaving_the_canvas_open_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(id(), assets.from_lovelace(3_000_000 + price - fee), open()),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_with_wrong_shares_left_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        vault_of(
          id(),
          assets.from_lovelace(3_000_000 + price - fee),
          Sold {
            payment_asset: ada(),
            funds_left: price - fee,
            shares_left: 16,
          },
        ),
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_moving_the_vault_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        Output { ..vault(), address: from_verification_key(buyer) },
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_without_the_sold_datum_fails() {
  !buy(
    with_outputs(
      buy_tx(),
      [
        Output { ..vault(), datum: NoDatum },
        fee_output(id(), assets.from_lovelace(fee)),
      ],
    ),
  )
}

test buy_minting_shares_fails() {
  !buy(Transaction { ..buy_tx(), mint: assets.from_asset(own, "Shrs", 1) })
}

test buy_a_sold_canvas_fails() fail {
  buy(
    Transaction {
      ..buy_tx(),
      inputs: [
        Input {
          output_reference: state_ref(),
          output: vault_of(
            id(),
            assets.from_lovelace(3_000_000 + price - fee),
            sold(),
          ),
        },
      ],
    },
  )
}

test two_buys_sharing_one_vault_fail() {
  // Two Canvases bought in one transaction cannot both point at one Vault:
  // each Vault must hold its own Canvas's state token and nothing else.
  let tx = Transaction {
    ..buy_tx(),
    inputs: [
      Input { output_reference: state_ref(), output: state_of(id(), open()) },
      Input {
        output_reference: other_state_ref(),
        output: state_of(other_id(), open()),
      },
    ],
  }
  !validate_buy(tx, other_state_ref(), protocol(), 0)
}

test two_buys_sharing_one_fee_output_fail() {
  let tx = Transaction {
    ..buy_tx(),
    inputs: [
      Input { output_reference: state_ref(), output: state_of(id(), open()) },
      Input {
        output_reference: other_state_ref(),
        output: state_of(other_id(), open()),
      },
    ],
    outputs: [
      vault(),
      vault_of(
        other_id(),
        assets.from_lovelace(3_000_000 + price - fee),
        sold(),
      ),
      fee_output(id(), assets.from_lovelace(fee)),
    ],
  }
  buy(tx) && !validate_buy(tx, other_state_ref(), protocol(), 1)
}
