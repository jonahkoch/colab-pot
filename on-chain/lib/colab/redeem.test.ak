//// Accept / reject tests for Redeem (ticket 07): canvas_rules.validate_redeem
//// (spend) and validate_redeem_mint (mint, `RedeemShares`), with a property
//// test that Redemptions in any order and of any size pay out exactly the
//// Vault's funds.

use aiken/collection/list
use aiken/fuzz
use cardano/address.{from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use colab/canvas_rules.{
  CanvasDatum, Open, Sold, amount_of, canvas_id, redeem_burn, redemption_payout,
  share_allotment, share_name, state_name, validate_redeem, validate_redeem_mint,
}
use colab/settings.{PaymentAsset}

// ----------------------------------------------------------------- fixtures

const own = #"cacacacacacacacacacacacacacacacacacacacacacacacacacacaca"

const usd_policy = #"31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66"

const creator = #"11111111111111111111111111111111111111111111111111111111"

const holder = #"33333333333333333333333333333333333333333333333333333333"

/// The Vault's own lovelace, apart from the funds (the state UTxO's ADA).
const base = 3_000_000

/// A 100 tADA / USDCx Sale less the 1% fee.
const funds = 99_000_000

/// Cap 4 after two Claims: 8 + 4.
const shares = 12

fn ada() -> PaymentAsset {
  PaymentAsset { policy_id: "", asset_name: "" }
}

fn usd() -> PaymentAsset {
  PaymentAsset { policy_id: usd_policy, asset_name: "USDCx" }
}

fn id() -> ByteArray {
  canvas_id(
    OutputReference {
      transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
      output_index: 3,
    },
  )
}

fn other_id() -> ByteArray {
  canvas_id(
    OutputReference {
      transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
      output_index: 4,
    },
  )
}

fn vault_ref() -> OutputReference {
  OutputReference {
    transaction_id: #"0202020202020202020202020202020202020202020202020202020202020202",
    output_index: 0,
  }
}

/// A Vault's value: `base` lovelace, the state token, and `left` of `asset`
/// (as lovelace for ADA).
fn vault_value(asset: PaymentAsset, left: Int) -> Assets {
  let with_token = assets.from_lovelace(base)
    |> assets.add(own, state_name(id()), 1)
  if asset == ada() {
    assets.add(with_token, "", "", left)
  } else {
    assets.add(with_token, asset.policy_id, asset.asset_name, left)
  }
}

fn vault_with(value: Assets, d: CanvasDatum) -> Output {
  Output {
    address: from_script(own),
    value,
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn vault(asset: PaymentAsset, left: Int, shares_left: Int) -> Output {
  vault_with(
    vault_value(asset, left),
    Sold { payment_asset: asset, funds_left: left, shares_left },
  )
}

/// Where the holder takes the payout (unchecked by the rule: the holder
/// builds the transaction).
fn holder_output(value: Assets) -> Output {
  Output {
    address: from_verification_key(holder),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

/// A Redemption of `x` Shares from a Vault in `asset` holding `left` for
/// `shares_left` Shares, built the way the off-chain builder does: the Vault
/// continues at output 0 unless the Shares are the last.
fn redeem_tx(
  asset: PaymentAsset,
  left: Int,
  shares_left: Int,
  x: Int,
) -> Transaction {
  let payout = redemption_payout(left, shares_left, x)
  let outputs = if x == shares_left {
    [holder_output(vault_value(asset, left))]
  } else {
    [
      vault(asset, left - payout, shares_left - x),
      holder_output(assets.from_lovelace(2_000_000)),
    ]
  }
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: vault_ref(),
        output: vault(asset, left, shares_left),
      },
    ],
    outputs,
    mint: redeem_burn(own, id(), x, shares_left),
  }
}

/// Both halves of the Redeem rule: the spend and the `RedeemShares` mint.
fn redeem(tx: Transaction) -> Bool {
  validate_redeem(tx, vault_ref(), 0) && validate_redeem_mint(tx, own, id())
}

fn with_outputs(tx: Transaction, outputs: List<Output>) -> Transaction {
  Transaction { ..tx, outputs }
}

fn with_mint(tx: Transaction, mint: Assets) -> Transaction {
  Transaction { ..tx, mint }
}

// ----------------------------------------------------------------- payout

test payout_is_pro_rata() {
  redemption_payout(funds, shares, 3) == funds / 4
}

test payout_rounds_down() {
  redemption_payout(100, 3, 1) == 33 && redemption_payout(100, 3, 2) == 66
}

test last_payout_is_everything() {
  redemption_payout(funds, shares, shares) == funds
}

// ----------------------------------------- the property: any order and size

/// Redeem all of a Vault's Shares in steps through both halves of the rule:
/// each step burns `size % shares_left + 1` Shares (so any size from one to
/// all of them), and the last step takes what is left. Returns what the
/// holders received in total, read off each transaction: the Payment asset
/// the Vault lost, or, on the last step, all it held.
fn redeem_all(
  asset: PaymentAsset,
  left: Int,
  shares_left: Int,
  sizes: List<Int>,
  paid: Int,
) -> Int {
  if shares_left == 0 {
    expect left == 0
    paid
  } else {
    let (x, rest) = when sizes is {
      [] -> (shares_left, [])
      [size, ..rest] -> (size % shares_left + 1, rest)
    }
    let tx = redeem_tx(asset, left, shares_left, x)
    expect redeem(tx)
    let payout = if x == shares_left {
      left
    } else {
      expect Some(next) = list.at(tx.outputs, 0)
      expect Sold { funds_left, .. } = {
        expect InlineDatum(raw) = next.datum
        expect d: CanvasDatum = raw
        d
      }
      // The Vault's datum and its value agree.
      expect
        amount_of(next.value, asset) == funds_left + if asset == ada() {
          base
        } else {
          0
        }
      left - funds_left
    }
    // No one is paid more than their exact pro-rata cut of what is left;
    // only the last Redemption takes the rounding dust.
    expect payout >= 0
    expect x == shares_left || payout * shares_left <= left * x
    redeem_all(asset, left - payout, shares_left - x, rest, paid + payout)
  }
}

fn redemption_run() -> Fuzzer<(Int, Int, List<Int>)> {
  fuzz.tuple3(
    fuzz.int_between(0, 1_000_000_000_000),
    fuzz.int_between(1, 1_073_741_824),
    fuzz.list_between(fuzz.int_between(0, 1_073_741_824), 0, 12),
  )
}

fn small_redemption_run() -> Fuzzer<(Int, Int, List<Int>)> {
  fuzz.tuple3(
    fuzz.int_between(0, 1_000),
    fuzz.int_between(1, 64),
    fuzz.list_between(fuzz.int_between(0, 64), 0, 70),
  )
}

test redemptions_pay_out_exactly_the_vault_ada(run via redemption_run()) {
  let (total, shares_left, sizes) = run
  redeem_all(ada(), total, shares_left, sizes, 0) == total
}

test redemptions_pay_out_exactly_the_vault_stablecoin(run via redemption_run()) {
  let (total, shares_left, sizes) = run
  redeem_all(usd(), total, shares_left, sizes, 0) == total
}

/// Few Shares and many steps: most runs end with every holder redeeming
/// in small pieces, and rounding dust is common.
test many_small_redemptions_pay_out_exactly_the_vault(
  run via small_redemption_run(),
) {
  let (total, shares_left, sizes) = run
  redeem_all(usd(), total, shares_left, sizes, 0) == total
}

// ----------------------------------------------------------------- accepted

test redeem_some_shares_ada() {
  redeem(redeem_tx(ada(), funds, shares, 3))
}

test redeem_some_shares_stablecoin() {
  redeem(redeem_tx(usd(), funds, shares, 5))
}

test redeem_last_shares_closes_the_vault() {
  let tx = redeem_tx(ada(), funds, shares, shares)
  redeem(tx) && assets.quantity_of(tx.mint, own, state_name(id())) == -1
}

test redeem_one_share() {
  redeem(redeem_tx(usd(), funds, shares, 1))
}

test redeem_may_add_lovelace_to_a_stablecoin_vault() {
  let tx = redeem_tx(usd(), funds, shares, 3)
  let payout = redemption_payout(funds, shares, 3)
  redeem(
    with_outputs(
      tx,
      [
        vault_with(
          vault_value(usd(), funds - payout)
            |> assets.add("", "", 1_000_000),
          Sold {
            payment_asset: usd(),
            funds_left: funds - payout,
            shares_left: 9,
          },
        ),
      ],
    ),
  )
}

// ----------------------------------------------------------------- rejected

test redeem_more_than_shares_left_fails() fail {
  let tx = redeem_tx(ada(), funds, shares, shares)
  redeem(with_mint(tx, redeem_burn(own, id(), shares + 1, shares + 1)))
}

test redeem_before_a_sale_fails() fail {
  let open = Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price: 100_000_000,
    cap: 4,
    claims_made: 2,
    shares_minted: share_allotment(4, 0) + share_allotment(4, 1),
  }
  let tx = redeem_tx(ada(), funds, shares, 3)
  redeem(
    Transaction {
      ..tx,
      inputs: [
        Input {
          output_reference: vault_ref(),
          output: vault_with(vault_value(ada(), 0), open),
        },
      ],
    },
  )
}

test redeem_mint_before_a_sale_fails() fail {
  let open = Open {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price: 100_000_000,
    cap: 4,
    claims_made: 2,
    shares_minted: shares,
  }
  let tx = redeem_tx(ada(), funds, shares, 3)
  validate_redeem_mint(
    Transaction {
      ..tx,
      inputs: [
        Input {
          output_reference: vault_ref(),
          output: vault_with(vault_value(ada(), 0), open),
        },
      ],
    },
    own,
    id(),
  )
}

test taking_more_than_the_payout_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  let payout = redemption_payout(funds, shares, 3)
  !redeem(
    with_outputs(
      tx,
      [
        vault_with(
          vault_value(ada(), funds - payout - 1),
          Sold {
            payment_asset: ada(),
            funds_left: funds - payout,
            shares_left: 9,
          },
        ),
      ],
    ),
  )
}

test taking_more_stablecoin_than_the_payout_fails() {
  let tx = redeem_tx(usd(), funds, shares, 3)
  let payout = redemption_payout(funds, shares, 3)
  !redeem(
    with_outputs(
      tx,
      [
        vault_with(
          vault_value(usd(), funds - payout - 1),
          Sold {
            payment_asset: usd(),
            funds_left: funds - payout,
            shares_left: 9,
          },
        ),
      ],
    ),
  )
}

test recording_more_funds_left_than_held_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  let payout = redemption_payout(funds, shares, 3)
  !redeem(
    with_outputs(
      tx,
      [
        vault_with(
          vault_value(ada(), funds - payout - 1),
          Sold {
            payment_asset: ada(),
            funds_left: funds - payout - 1,
            shares_left: 9,
          },
        ),
      ],
    ),
  )
}

test wrong_shares_left_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  let payout = redemption_payout(funds, shares, 3)
  !redeem(with_outputs(tx, [vault(ada(), funds - payout, 10)]))
}

test burning_no_shares_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  !validate_redeem(with_mint(tx, assets.zero), vault_ref(), 0)
}

test minting_shares_fails() fail {
  let tx = redeem_tx(ada(), funds, shares, 3)
  redeem(with_mint(tx, assets.from_asset(own, share_name(id()), 3)))
}

test last_redemption_keeping_the_state_token_fails() {
  let tx = redeem_tx(ada(), funds, shares, shares)
  !redeem(with_mint(tx, assets.from_asset(own, share_name(id()), -shares)))
}

test burning_the_state_token_early_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  !redeem(
    with_mint(
      tx,
      assets.from_asset(own, share_name(id()), -3)
        |> assets.add(own, state_name(id()), -1),
    ),
  )
}

test burning_another_canvas_shares_fails() fail {
  let tx = redeem_tx(ada(), funds, shares, 3)
  redeem(with_mint(tx, assets.from_asset(own, share_name(other_id()), -3)))
}

test burning_extra_tokens_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  !redeem(
    with_mint(
      tx,
      redeem_burn(own, id(), 3, shares)
        |> assets.add(own, share_name(other_id()), -1),
    ),
  )
}

test moving_the_vault_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  let payout = redemption_payout(funds, shares, 3)
  let moved = Output {
    ..vault(ada(), funds - payout, 9),
    address: from_verification_key(holder),
  }
  !redeem(with_outputs(tx, [moved]))
}

test vault_output_index_must_point_at_the_vault() fail {
  let tx = redeem_tx(ada(), funds, shares, 3)
  validate_redeem(tx, vault_ref(), 1)
}

test redeem_mint_without_the_vault_fails() fail {
  let tx = redeem_tx(ada(), funds, shares, 3)
  validate_redeem_mint(Transaction { ..tx, inputs: [] }, own, id())
}

test redeem_mint_with_vault_elsewhere_fails() {
  let tx = redeem_tx(ada(), funds, shares, 3)
  let elsewhere = Output {
    ..vault(ada(), funds, shares),
    address: from_verification_key(holder),
  }
  !validate_redeem_mint(
    Transaction {
      ..tx,
      inputs: [Input { output_reference: vault_ref(), output: elsewhere }],
    },
    own,
    id(),
  )
}
