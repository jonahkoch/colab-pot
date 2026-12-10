//// coLab Pot Canvas: the state datum, the per-Canvas asset names, the
//// Halving schedule, and the Open, Claim, Raise price, Cancel, Buy and Redeem
//// rules. The `canvas` validator
//// (validators/canvas.ak) is a thin wrapper over this module.
//// See spec/canvas.md.
////
//// One `canvas` script is both the minting policy and the spending validator
//// of every Canvas, so its hash is the policy id of every Canvas token and the
//// payment credential of every state UTxO. A Canvas is told apart by its
//// Canvas id, a hash of the seed UTxO its Open spent, which is the tail of all
//// three of its asset names. A UTxO can be spent only once, so a Canvas id, and
//// every token named after it, can be opened only once.

use aiken/collection/dict
use aiken/collection/list
use aiken/collection/pairs
use aiken/crypto.{VerificationKeyHash, blake2b_224}
use aiken/math
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Spend, Transaction,
}
use colab/settings.{PaymentAsset, ProtocolSettings, bps_denominator}

/// Asset-name prefix of the Canvas NFT ("Cnvs"): what a Buyer receives.
pub const nft_prefix = "Cnvs"

/// Asset-name prefix of the state token ("Stat"): marks the state UTxO.
pub const state_prefix = "Stat"

/// Asset-name prefix of the Share token ("Shrs").
pub const share_prefix = "Shrs"

/// The datum of a Canvas's state UTxO.
pub type CanvasDatum {
  /// Taking Claims and for sale at `asking_price`. The Canvas has
  /// 2^`cap` Shares in all, of which `shares_minted` exist.
  Open {
    creator: VerificationKeyHash,
    /// The seed image's IPFS CID (UTF-8 bytes), the root of the remix tree.
    seed_image: ByteArray,
    payment_asset: PaymentAsset,
    /// In the smallest unit of `payment_asset`.
    asking_price: Int,
    /// The Contributor cap: the most Claims this Canvas allows.
    cap: Int,
    claims_made: Int,
    shares_minted: Int,
  }
  /// Sold: the state UTxO is now the Vault (ticket 06).
  Sold { payment_asset: PaymentAsset, funds_left: Int, shares_left: Int }
}

/// Redeemer of the `canvas` minting policy.
pub type CanvasMint {
  /// Open a Canvas: spend `seed`, mint its Canvas NFT, state token and the
  /// Creator's Shares, and lock the state UTxO at output `state_output`.
  OpenCanvas { seed: OutputReference, state_output: Int }
  /// Mint a Claim's Shares. The spend of the Canvas's state UTxO with
  /// `Claim` checks the amount; this only checks that such a spend happens.
  ClaimShares
  /// Cancel a Canvas: burn its Canvas NFT, state token and every Share it
  /// minted. The state UTxO is spent with the `Cancel` spend redeemer.
  CancelCanvas { canvas_id: ByteArray }
  /// Redeem Shares of Canvas `canvas_id` from its Vault: burn them, and the
  /// state token too when they are the last. The spend of the Vault with
  /// `Redeem` checks the payout; this checks the burn against the Vault.
  RedeemShares { canvas_id: ByteArray }
}

/// Redeemer of the `canvas` spending validator: the actions on a Canvas's
/// state UTxO (Open) or Vault (Sold).
///
/// ORDER MATTERS: `Claim` must stay the FIRST constructor (index 0). The
/// ClaimShares mint rule recognises a Claim spend by comparing the redeemer's
/// encoding, so add new actions AFTER `Claim`, never before it.
pub type CanvasSpend {
  /// Approve a Claim request: mint the next Halving allotment to its claimant.
  Claim
  /// Raise the Asking price to `new_price`; the state UTxO continues at
  /// output `state_output`.
  RaisePrice { new_price: Int, state_output: Int }
  /// Cancel the Canvas; the mint runs `CancelCanvas`.
  Cancel
  /// Buy the Canvas at its Asking price (a Buyout when the Buyer is the
  /// Creator). The state UTxO continues as the Vault at output `vault_output`.
  Buy { vault_output: Int }
  /// Redeem Shares from the Vault; the mint runs `RedeemShares`. Unless the
  /// Shares burned are the last, the Vault continues at output `vault_output`
  /// (ignored on the last Redemption).
  Redeem { vault_output: Int }
}

/// The datum of a Claim request UTxO at the `claim_request` script (see
/// `colab/requests`). Defined here because the Claim rule reads it.
pub type ClaimRequest {
  /// The `canvas` script's hash: the policy id of the Canvas's tokens.
  canvas_policy: PolicyId,
  /// The Canvas id (28 bytes) this request is for.
  canvas_id: ByteArray,
  /// IPFS CID (UTF-8 bytes) of the Contribution: the remix image.
  contribution: ByteArray,
  /// IPFS CID (UTF-8 bytes) of the image it remixes: the seed image or an
  /// earlier Contribution. With `contribution` it makes the remix tree.
  parent: ByteArray,
  /// Who receives the Shares and the deposit back, and who may withdraw.
  claimant: Address,
}

/// The Canvas id: blake2b-224 of the seed's output index as one byte followed
/// by its transaction id. 28 bytes, so a 4-byte prefix plus the id fits
/// the 32-byte asset-name limit. Fails for an output index above 255.
pub fn canvas_id(seed: OutputReference) -> ByteArray {
  let OutputReference { transaction_id, output_index } = seed
  expect output_index >= 0 && output_index < 256
  blake2b_224(bytearray.push(transaction_id, output_index))
}

pub fn nft_name(id: ByteArray) -> AssetName {
  bytearray.concat(nft_prefix, id)
}

pub fn state_name(id: ByteArray) -> AssetName {
  bytearray.concat(state_prefix, id)
}

pub fn share_name(id: ByteArray) -> AssetName {
  bytearray.concat(share_prefix, id)
}

/// Shares a Canvas with Contributor cap `cap` has in all: 2^cap.
pub fn total_shares(cap: Int) -> Int {
  math.pow2(cap)
}

/// Shares Claim number `claim_index` takes (0 is the Creator's first Claim at
/// Open): half of those not yet claimed, 2^(cap - 1 - claim_index). The last
/// Claim, `claim_index` = cap - 1, takes one Share.
pub fn share_allotment(cap: Int, claim_index: Int) -> Int {
  expect claim_index >= 0 && claim_index < cap
  math.pow2(cap - 1 - claim_index)
}

/// Is `datum` a new Canvas the Protocol settings allow to open?
pub fn is_valid_new_canvas(
  datum: CanvasDatum,
  protocol: ProtocolSettings,
) -> Bool {
  when datum is {
    Open {
      seed_image,
      payment_asset,
      asking_price,
      cap,
      claims_made,
      shares_minted,
      ..
    } -> and {
        list.has(protocol.allowed_payment_assets, payment_asset),
        cap >= 1,
        cap <= protocol.max_cap,
        asking_price > 0,
        seed_image != "",
        claims_made == 1,
        // `and` short-circuits, so this runs only with the cap in range.
        shares_minted == share_allotment(cap, 0),
      }
    Sold { .. } -> False
  }
}

/// The Open rule. The transaction must:
/// - spend `seed`;
/// - mint under this policy exactly one Canvas NFT, one state token and
///   2^(cap - 1) Shares named after `canvas_id(seed)`, and nothing else;
/// - lock the state UTxO at output `state_output`: this script's address with
///   no stake credential, no reference script, holding ADA plus exactly the
///   Canvas NFT and the state token, with an inline `Open` datum that
///   `is_valid_new_canvas` accepts under the current Protocol settings;
/// - be signed by the datum's Creator.
/// Where the Creator's Shares go is up to the Creator, who signs.
pub fn validate_open(
  self: Transaction,
  own_policy: PolicyId,
  protocol: ProtocolSettings,
  seed: OutputReference,
  state_output: Int,
) -> Bool {
  let Transaction { inputs, outputs, mint, extra_signatories, .. } = self
  let id = canvas_id(seed)
  expect Some(state) = list.at(outputs, state_output)
  expect InlineDatum(raw) = state.datum
  expect datum: CanvasDatum = raw
  expect Open { creator, shares_minted, .. } = datum
  let identity = assets.from_asset(own_policy, nft_name(id), 1)
    |> assets.add(own_policy, state_name(id), 1)
  let expected_mint = identity
    |> assets.add(own_policy, share_name(id), shares_minted)
  and {
    list.any(inputs, fn(input) { input.output_reference == seed }),
    is_valid_new_canvas(datum, protocol),
    list.has(extra_signatories, creator),
    state.address == Address {
      payment_credential: Script(own_policy),
      stake_credential: None,
    },
    state.reference_script == None,
    assets.without_lovelace(state.value) == identity,
    assets.tokens(mint, own_policy) == assets.tokens(expected_mint, own_policy),
  }
}

/// The Canvas id of a state UTxO's value: the tail of the one `Stat…` token
/// under `own_policy` it holds.
pub fn state_canvas_id(value: Assets, own_policy: PolicyId) -> ByteArray {
  expect [name] = assets.tokens(value, own_policy)
    |> dict.keys
    |> list.filter(fn(name) { bytearray.starts_with(name, state_prefix) })
  bytearray.drop(name, bytearray.length(state_prefix))
}

/// The ClaimShares mint rule: the transaction spends a state UTxO of this
/// script with the `Claim` redeemer, whose rule fixes what is minted.
pub fn validate_claim_mint(self: Transaction, own_policy: PolicyId) -> Bool {
  let claim: Data = Claim
  list.any(
    self.inputs,
    fn(input) {
      input.output.address.payment_credential == Script(own_policy) && pairs.get_first(
        self.redeemers,
        Spend(input.output_reference),
      ) == Some(claim)
    },
  )
}

/// The Claim rule, for the state UTxO `own_ref` with datum `datum`. The
/// transaction must:
/// - find the Canvas Open, with `claims_made < cap` (no Claim past the cap,
///   none after a Sale);
/// - be signed by the Creator;
/// - spend exactly one input at the `claim_request` script (`request_hash`),
///   a request for this Canvas (its policy and id) holding at least the
///   Protocol settings' `claim_request_deposit`;
/// - mint under this policy exactly 2^(cap - 1 - claims_made) Shares of this
///   Canvas, and nothing else;
/// - pay at least those Shares to the request's claimant;
/// - carry the state UTxO forward: one output holding this Canvas's state
///   token, at the same address, no reference script, the same tokens and at
///   least the same lovelace, and the same `Open` datum with `claims_made`
///   one higher and `shares_minted` grown by the allotment.
/// The request's own rule (`requests.validate_consume`) pays the deposit back.
pub fn validate_claim(
  self: Transaction,
  own_policy: PolicyId,
  protocol: ProtocolSettings,
  request_hash: ByteArray,
  datum: CanvasDatum,
  own_ref: OutputReference,
) -> Bool {
  when datum is {
    Sold { .. } -> False
    Open {
      creator,
      seed_image,
      payment_asset,
      asking_price,
      cap,
      claims_made,
      shares_minted,
    } ->
      if claims_made >= cap {
        False
      } else {
        let Transaction { inputs, outputs, mint, extra_signatories, .. } = self
        expect Some(own_input) = transaction.find_input(inputs, own_ref)
        let own_output = own_input.output
        let id = state_canvas_id(own_output.value, own_policy)
        let shares = share_name(id)
        let allotment = share_allotment(cap, claims_made)
        expect [request_input] = list.filter(
          inputs,
          fn(input) {
            input.output.address.payment_credential == Script(request_hash)
          },
        )
        expect InlineDatum(raw_request) = request_input.output.datum
        expect request: ClaimRequest = raw_request
        expect [next] = list.filter(
          outputs,
          fn(output) {
            assets.quantity_of(output.value, own_policy, state_name(id)) == 1
          },
        )
        let next_datum = Open {
          creator,
          seed_image,
          payment_asset,
          asking_price,
          cap,
          claims_made: claims_made + 1,
          shares_minted: shares_minted + allotment,
        }
        and {
          list.has(extra_signatories, creator),
          request.canvas_policy == own_policy,
          request.canvas_id == id,
          assets.lovelace_of(request_input.output.value) >= protocol.claim_request_deposit,
          assets.tokens(mint, own_policy) == assets.tokens(
            assets.from_asset(own_policy, shares, allotment),
            own_policy,
          ),
          list.any(
            outputs,
            fn(output) {
              output.address == request.claimant && assets.quantity_of(
                output.value,
                own_policy,
                shares,
              ) >= allotment
            },
          ),
          next.address == own_output.address,
          next.reference_script == None,
          assets.without_lovelace(next.value) == assets.without_lovelace(
            own_output.value,
          ),
          assets.lovelace_of(next.value) >= assets.lovelace_of(own_output.value),
          next.datum == InlineDatum(next_datum),
        }
      }
  }
}

/// The input being spent. Fails if it is not in the transaction.
fn own_input(self: Transaction, own_ref: OutputReference) -> Output {
  expect Some(input) = transaction.find_input(self.inputs, own_ref)
  input.output
}

/// The `Open` datum of a state UTxO, with its whole record. Fails otherwise.
fn open_datum(output: Output) -> CanvasDatum {
  expect InlineDatum(raw) = output.datum
  expect datum: CanvasDatum = raw
  expect Open { .. } = datum
  datum
}

/// The Raise price rule. The state UTxO `own_ref` must hold an `Open` datum,
/// and the transaction must:
/// - be signed by its Creator;
/// - continue it at output `state_output`: the same address, no reference
///   script, the same tokens, at least the same ADA, and the same `Open`
///   datum except `asking_price = new_price`, where `new_price` is at least
///   the old Asking price (the price never goes down);
/// - mint or burn nothing under this script's policy.
/// The continuing output holds this Canvas's state token, which no other
/// state UTxO has, so two Raise prices can't share one output.
pub fn validate_raise_price(
  self: Transaction,
  own_ref: OutputReference,
  new_price: Int,
  state_output: Int,
) -> Bool {
  let input = own_input(self, own_ref)
  let datum = open_datum(input)
  expect  
      Open {
        creator,
        seed_image,
        payment_asset,
        asking_price,
        cap,
        claims_made,
        shares_minted,
      }
    = datum
  expect Script(own_policy) = input.address.payment_credential
  expect Some(output) = list.at(self.outputs, state_output)
  expect InlineDatum(raw) = output.datum
  expect new_datum: CanvasDatum = raw
  and {
    new_price >= asking_price,
    list.has(self.extra_signatories, creator),
    output.address == input.address,
    output.reference_script == None,
    assets.without_lovelace(output.value) == assets.without_lovelace(
      input.value,
    ),
    assets.lovelace_of(output.value) >= assets.lovelace_of(input.value),
    new_datum == Open {
      creator,
      seed_image,
      payment_asset,
      asking_price: new_price,
      cap,
      claims_made,
      shares_minted,
    },
    dict.is_empty(assets.tokens(self.mint, own_policy)),
  }
}

/// The spend half of Cancel. The state UTxO `own_ref` must hold an `Open`
/// datum, the Creator must sign, and the transaction must burn its state
/// token, which makes the `canvas` policy run (`validate_cancel_mint` checks
/// the full burn).
pub fn validate_cancel_spend(
  self: Transaction,
  own_ref: OutputReference,
) -> Bool {
  let input = own_input(self, own_ref)
  expect Open { creator, .. } = open_datum(input)
  expect Script(own_policy) = input.address.payment_credential
  let own_tokens = assets.tokens(input.value, own_policy)
  let mint_tokens = assets.tokens(self.mint, own_policy)
  and {
    list.has(self.extra_signatories, creator),
    !dict.is_empty(own_tokens),
    // Every token of ours the state UTxO holds (the Canvas NFT and the state
    // token) is burned.
    dict.foldl(
      own_tokens,
      True,
      fn(name, qty, ok) { ok && dict.get(mint_tokens, name) == Some(-qty) },
    ),
  }
}

/// The mint half of Cancel. The transaction must spend the state UTxO of
/// Canvas `id` (this script's address, holding its state token) with an `Open`
/// datum, be signed by its Creator, and burn under this policy exactly its
/// Canvas NFT, its state token and all `shares_minted` Shares, so every Share
/// holder must have handed theirs back. Nothing else is minted or burned under
/// this policy. Where the ADA goes is up to the Creator, who signs.
pub fn validate_cancel_mint(
  self: Transaction,
  own_policy: PolicyId,
  id: ByteArray,
) -> Bool {
  let Transaction { inputs, mint, extra_signatories, .. } = self
  expect Some(state) = list.find(
    inputs,
    fn(input) {
      assets.quantity_of(input.output.value, own_policy, state_name(id)) == 1
    },
  )
  expect Open { creator, shares_minted, .. } = open_datum(state.output)
  let expected_burn = assets.from_asset(own_policy, nft_name(id), -1)
    |> assets.add(own_policy, state_name(id), -1)
    |> assets.add(own_policy, share_name(id), -shares_minted)
  and {
    state.output.address.payment_credential == Script(own_policy),
    list.has(extra_signatories, creator),
    assets.tokens(mint, own_policy) == assets.tokens(expected_burn, own_policy),
  }
}

// ----------------------------------------------------------------- Buy

/// The protocol fee on a Sale at `asking_price`: `fee_bps` basis points of
/// it, rounded down.
pub fn sale_fee(asking_price: Int, fee_bps: Int) -> Int {
  asking_price * fee_bps / bps_denominator
}

/// How much of `asset` a value holds (lovelace for ADA).
pub fn amount_of(value: Assets, asset: PaymentAsset) -> Int {
  assets.quantity_of(value, asset.policy_id, asset.asset_name)
}

/// The Buy rule (also the Buyout: the Creator buying is no special case).
/// The state UTxO `own_ref` must hold an `Open` datum, and the transaction
/// must:
/// - continue it as the Vault at output `vault_output`: the same address, no
///   reference script, holding exactly the state token plus the Payment
///   asset it held grown by `asking_price - fee` (for ADA: exactly its
///   lovelace plus that), at least its lovelace, and the datum
///   `Sold { payment_asset, funds_left: asking_price - fee, shares_left:
///   shares_minted }`. So the Canvas NFT leaves the script and Claims close;
/// - when the fee is above zero, pay at least the fee in the Payment asset to
///   the Protocol settings' `fee_address`, in an output whose inline datum is
///   the Canvas id (so one fee output can't serve two Sales);
/// - mint or burn nothing under this script's policy.
/// Anyone may buy; no signature is needed. Where the Canvas NFT goes is up to
/// the Buyer, who builds the transaction.
pub fn validate_buy(
  self: Transaction,
  own_ref: OutputReference,
  protocol: ProtocolSettings,
  vault_output: Int,
) -> Bool {
  let input = own_input(self, own_ref)
  expect Open { payment_asset, asking_price, shares_minted, .. } = open_datum(
    input,
  )
  expect Script(own_policy) = input.address.payment_credential
  let id = state_canvas_id(input.value, own_policy)
  let fee = sale_fee(asking_price, protocol.fee_bps)
  let funds = asking_price - fee
  expect Some(vault) = list.at(self.outputs, vault_output)
  let is_ada = payment_asset.policy_id == assets.ada_policy_id
  let expected_tokens = if is_ada {
    assets.from_asset(own_policy, state_name(id), 1)
  } else {
    assets.from_asset(own_policy, state_name(id), 1)
      |> assets.add(
          payment_asset.policy_id,
          payment_asset.asset_name,
          amount_of(input.value, payment_asset) + funds,
        )
  }
  let id_datum: Data = id
  and {
    vault.address == input.address,
    vault.reference_script == None,
    assets.without_lovelace(vault.value) == expected_tokens,
    if is_ada {
      assets.lovelace_of(vault.value) == assets.lovelace_of(input.value) + funds
    } else {
      assets.lovelace_of(vault.value) >= assets.lovelace_of(input.value)
    },
    vault.datum == InlineDatum(
      Sold { payment_asset, funds_left: funds, shares_left: shares_minted },
    ),
    fee == 0 || list.any(
      self.outputs,
      fn(output) {
        output.address == protocol.fee_address && output.datum == InlineDatum(
          id_datum,
        ) && amount_of(output.value, payment_asset) >= fee
      },
    ),
    dict.is_empty(assets.tokens(self.mint, own_policy)),
  }
}

// ----------------------------------------------------------------- Redeem

/// What redeeming `x` of a Vault's `shares_left` Shares pays out of its
/// `funds_left`: floor(funds_left × x ÷ shares_left). The last Redemption
/// (x = shares_left) pays all of `funds_left`, and takes any other value the
/// Vault holds too (its lovelace).
pub fn redemption_payout(funds_left: Int, shares_left: Int, x: Int) -> Int {
  funds_left * x / shares_left
}

/// What a Redemption of `x` Shares of Canvas `id` burns under `own_policy`:
/// the Shares, plus the state token when they are the last `shares_left`.
pub fn redeem_burn(
  own_policy: PolicyId,
  id: ByteArray,
  x: Int,
  shares_left: Int,
) -> Assets {
  let shares = assets.from_asset(own_policy, share_name(id), -x)
  if x == shares_left {
    shares |> assets.add(own_policy, state_name(id), -1)
  } else {
    shares
  }
}

/// Shares of Canvas `id` that `mint` burns (negative when it mints them).
fn shares_burned(mint: Assets, own_policy: PolicyId, id: ByteArray) -> Int {
  -assets.quantity_of(mint, own_policy, share_name(id))
}

/// Is `mint` a Redemption from a Vault with `shares_left` Shares: it burns
/// x Shares of Canvas `id` with 0 < x <= shares_left, plus the state token
/// exactly when x = shares_left, and nothing else under `own_policy`?
fn is_redeem_burn(
  mint: Assets,
  own_policy: PolicyId,
  id: ByteArray,
  shares_left: Int,
) -> Bool {
  let x = shares_burned(mint, own_policy, id)
  and {
    x > 0,
    x <= shares_left,
    assets.tokens(mint, own_policy) == assets.tokens(
      redeem_burn(own_policy, id, x, shares_left),
      own_policy,
    ),
  }
}

/// The `Sold` datum of a Vault. Fails otherwise.
fn sold_datum(output: Output) -> CanvasDatum {
  expect InlineDatum(raw) = output.datum
  expect datum: CanvasDatum = raw
  expect Sold { .. } = datum
  datum
}

/// The Redeem rule (spend). The UTxO `own_ref` must be a Vault (a `Sold`
/// datum), and the transaction must:
/// - burn x of its Canvas's Shares, 0 < x <= `shares_left`, and nothing else
///   under this policy except, exactly when x = `shares_left`, the state
///   token (so the last Redemption closes the Vault);
/// - unless x = `shares_left`, continue the Vault at output `vault_output`:
///   the same address, no reference script, exactly the state token plus
///   the Payment asset it held less the payout
///   floor(funds_left × x ÷ shares_left) (for ADA: exactly its lovelace less
///   that; otherwise at least its lovelace), and the datum
///   `Sold { payment_asset, funds_left - payout, shares_left - x }`.
/// Anyone holding Shares may redeem and no signature is needed: whoever
/// burns the Shares builds the transaction and takes the payout. On the last
/// Redemption that is all the Vault holds, rounding dust included.
pub fn validate_redeem(
  self: Transaction,
  own_ref: OutputReference,
  vault_output: Int,
) -> Bool {
  let input = own_input(self, own_ref)
  expect Sold { payment_asset, funds_left, shares_left } = sold_datum(input)
  expect Script(own_policy) = input.address.payment_credential
  let id = state_canvas_id(input.value, own_policy)
  let x = shares_burned(self.mint, own_policy, id)
  and {
    is_redeem_burn(self.mint, own_policy, id, shares_left),
    x == shares_left || vault_continues(
      self,
      input,
      own_policy,
      id,
      payment_asset,
      funds_left,
      shares_left,
      x,
      vault_output,
    ),
  }
}

/// The Vault after a Redemption of `x` (< shares_left) Shares: see
/// `validate_redeem`.
fn vault_continues(
  self: Transaction,
  input: Output,
  own_policy: PolicyId,
  id: ByteArray,
  payment_asset: PaymentAsset,
  funds_left: Int,
  shares_left: Int,
  x: Int,
  vault_output: Int,
) -> Bool {
  expect Some(vault) = list.at(self.outputs, vault_output)
  let payout = redemption_payout(funds_left, shares_left, x)
  let is_ada = payment_asset.policy_id == assets.ada_policy_id
  let expected_tokens = if is_ada {
    assets.from_asset(own_policy, state_name(id), 1)
  } else {
    assets.from_asset(own_policy, state_name(id), 1)
      |> assets.add(
          payment_asset.policy_id,
          payment_asset.asset_name,
          amount_of(input.value, payment_asset) - payout,
        )
  }
  and {
    vault.address == input.address,
    vault.reference_script == None,
    assets.without_lovelace(vault.value) == expected_tokens,
    if is_ada {
      assets.lovelace_of(vault.value) == assets.lovelace_of(input.value) - payout
    } else {
      assets.lovelace_of(vault.value) >= assets.lovelace_of(input.value)
    },
    vault.datum == InlineDatum(
      Sold {
        payment_asset,
        funds_left: funds_left - payout,
        shares_left: shares_left - x,
      },
    ),
  }
}

/// The Redeem rule (mint, `RedeemShares { canvas_id }`). The transaction
/// must spend the Vault of Canvas `id`: an input at this script's address
/// holding its state token, with a `Sold` datum, and burn under this policy
/// exactly what a Redemption from it may (`is_redeem_burn`). The state
/// token is burned only here, so this rule reads the Vault itself rather
/// than trusting the spend. Spending the Vault runs `validate_redeem`, the
/// only spend rule a `Sold` datum passes, which checks the payout.
pub fn validate_redeem_mint(
  self: Transaction,
  own_policy: PolicyId,
  id: ByteArray,
) -> Bool {
  expect Some(state) = list.find(
    self.inputs,
    fn(input) {
      assets.quantity_of(input.output.value, own_policy, state_name(id)) == 1
    },
  )
  expect Sold { shares_left, .. } = sold_datum(state.output)
  and {
    state.output.address.payment_credential == Script(own_policy),
    is_redeem_burn(self.mint, own_policy, id, shares_left),
  }
}
