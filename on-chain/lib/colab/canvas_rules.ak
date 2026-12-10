//// coLab Pot Canvas: the state datum, the per-Canvas asset names, the
//// Halving schedule, and the Open rule. The `canvas` validator
//// (validators/canvas.ak) is a thin wrapper over this module.
//// See spec/canvas.md.
////
//// One `canvas` script is both the minting policy and the spending validator
//// of every Canvas, so its hash is the policy id of every Canvas token and the
//// payment credential of every state UTxO. A Canvas is told apart by its
//// Canvas id, a hash of the seed UTxO its Open spent, which is the tail of all
//// three of its asset names. A UTxO can be spent only once, so a Canvas id, and
//// every token named after it, can be opened only once.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, blake2b_224}
use aiken/math
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use colab/settings.{PaymentAsset, ProtocolSettings}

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
