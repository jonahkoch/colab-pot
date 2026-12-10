//// coLab Pot Protocol settings: the value held in `current` of the protocol's
//// ContractsLibrary Settings instance (see spec/PROTOCOL_SETTINGS.md).
////
//// The Settings contract itself (launch, propose / delayed apply, close) is
//// ContractsLibrary's; this module only says which values are admissible and
//// how Canvas validators read them.

use aiken/collection/list
use cardano/address.{Address}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

/// The largest Contributor cap any Canvas may use: 2^30 Shares (ADR 0001).
pub const max_contributor_cap = 30

/// Basis-point denominator: a `fee_bps` of 100 is 1%.
pub const bps_denominator = 10_000

/// An asset a Canvas may be priced and paid in. tADA / ADA is the empty
/// policy id with the empty asset name.
pub type PaymentAsset {
  policy_id: PolicyId,
  asset_name: AssetName,
}

/// Protocol-wide settings.
pub type ProtocolSettings {
  /// Payment assets a Creator may choose for a Canvas. Non-empty, no repeats.
  allowed_payment_assets: List<PaymentAsset>,
  /// Largest Contributor cap a Canvas may set, 1..=`max_contributor_cap`.
  max_cap: Int,
  /// Lovelace a Contributor locks with a Claim request. Positive.
  claim_request_deposit: Int,
  /// Protocol fee on each Sale, in basis points, 0..=`bps_denominator`.
  fee_bps: Int,
  /// Where the protocol fee is paid.
  fee_address: Address,
}

/// Is `settings` an admissible Protocol settings value?
pub fn is_valid(settings: ProtocolSettings) -> Bool {
  let  
      ProtocolSettings {
        allowed_payment_assets,
        max_cap,
        claim_request_deposit,
        fee_bps,
        ..
      }
    = settings
  and {
    allowed_payment_assets != [],
    list.unique(allowed_payment_assets) == allowed_payment_assets,
    max_cap >= 1,
    max_cap <= max_contributor_cap,
    claim_request_deposit > 0,
    fee_bps >= 0,
    fee_bps <= bps_denominator,
  }
}

/// The `validate_datum` predicate handed to ContractsLibrary's Settings
/// validator: `data` must be a well-formed, admissible `ProtocolSettings`.
/// Returns False (never fails) on any other shape.
pub fn validate_datum(data: Data) -> Bool {
  if data is settings: ProtocolSettings {
    is_valid(settings)
  } else {
    False
  }
}

/// The active Protocol settings, read from the Settings UTxO passed as a
/// reference input. `settings_policy` and `settings_token_name` must be
/// validator parameters (never datum or redeemer data); see
/// `contracts_library/settings/utils.get_settings_datum`.
pub fn read(
  self: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ProtocolSettings {
  let datum = get_settings_datum(self, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings
}
