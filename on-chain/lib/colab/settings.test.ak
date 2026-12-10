use aiken/builtin.{constr_data, i_data}
use aiken/fuzz
use aiken/interval
use cardano/address.{VerificationKey, from_script, from_verification_key}
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use colab/settings.{
  PaymentAsset, ProtocolSettings, is_valid, max_contributor_cap, read,
  validate_datum,
}
use contracts_library/settings/reference.{reference_mint, reference_spend}
use contracts_library/settings/types.{Apply, Mint, Propose, SettingsDatum}

// ----------------------------------------------------------------- fixtures

const policy = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const token = "settings"

const applier = #"22222222222222222222222222222222222222222222222222222222"

const proposer = #"11111111111111111111111111111111111111111111111111111111"

const usdcx_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

fn ada() -> PaymentAsset {
  PaymentAsset { policy_id: "", asset_name: "" }
}

fn usdcx() -> PaymentAsset {
  PaymentAsset { policy_id: usdcx_policy, asset_name: "USDCx" }
}

fn good() -> ProtocolSettings {
  ProtocolSettings {
    allowed_payment_assets: [ada(), usdcx()],
    max_cap: 30,
    claim_request_deposit: 2_000_000,
    fee_bps: 100,
    fee_address: from_verification_key(applier),
  }
}

fn seed_ref() -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: 0 }
}

fn settings_output(current: Data) -> Output {
  Output {
    address: from_script(policy),
    value: assets.from_lovelace(2_000_000) |> assets.add(policy, token, 1),
    datum: InlineDatum(SettingsDatum { current, next: None, next_apply: None }),
    reference_script: None,
  }
}

/// A launch transaction: spends the seed, mints the NFT, locks `current`.
fn launch_tx(current: Data) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: seed_ref(),
        output: Output {
          address: from_verification_key(applier),
          value: assets.from_lovelace(10_000_000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [settings_output(current)],
    mint: assets.from_asset(policy, token, 1),
    extra_signatories: [applier],
  }
}

fn launch(current: Data) -> Bool {
  reference_mint(
    seed_ref(),
    VerificationKey(applier),
    token,
    Mint { out_ix: 0 },
    policy,
    launch_tx(current),
    validate_datum,
  )
}

// ------------------------------------------------- is_valid: accept / reject

test good_settings_are_valid() {
  is_valid(good())
}

test ada_only_is_valid() {
  is_valid(ProtocolSettings { ..good(), allowed_payment_assets: [ada()] })
}

test cap_at_the_ceiling_is_valid() {
  is_valid(ProtocolSettings { ..good(), max_cap: max_contributor_cap })
}

test cap_of_one_is_valid() {
  is_valid(ProtocolSettings { ..good(), max_cap: 1 })
}

test zero_fee_is_valid() {
  is_valid(ProtocolSettings { ..good(), fee_bps: 0 })
}

test no_payment_assets_is_invalid() {
  !is_valid(ProtocolSettings { ..good(), allowed_payment_assets: [] })
}

test repeated_payment_asset_is_invalid() {
  !is_valid(
    ProtocolSettings { ..good(), allowed_payment_assets: [ada(), ada()] },
  )
}

test cap_above_30_is_invalid() {
  !is_valid(ProtocolSettings { ..good(), max_cap: 31 })
}

test cap_of_zero_is_invalid() {
  !is_valid(ProtocolSettings { ..good(), max_cap: 0 })
}

test zero_deposit_is_invalid() {
  !is_valid(ProtocolSettings { ..good(), claim_request_deposit: 0 })
}

test negative_fee_is_invalid() {
  !is_valid(ProtocolSettings { ..good(), fee_bps: -1 })
}

test fee_above_100_percent_is_invalid() {
  !is_valid(ProtocolSettings { ..good(), fee_bps: 10_001 })
}

test any_cap_in_range_is_valid(cap via fuzz.int_between(1, max_contributor_cap)) {
  is_valid(ProtocolSettings { ..good(), max_cap: cap })
}

test any_cap_above_the_ceiling_is_invalid(cap via fuzz.int_at_least(31)) {
  !is_valid(ProtocolSettings { ..good(), max_cap: cap })
}

// ------------------------------------------------- validate_datum: raw Data

test validate_datum_accepts_good_settings() {
  validate_datum(good())
}

test validate_datum_rejects_invalid_settings() {
  !validate_datum(ProtocolSettings { ..good(), max_cap: 31 })
}

test validate_datum_rejects_other_shapes() {
  !validate_datum(constr_data(0, [i_data(42)]))
}

test validate_datum_rejects_an_int() {
  !validate_datum(i_data(42))
}

// ------------------------------------------- the library's Settings contract

test launch_with_good_settings_succeeds() {
  launch(good())
}

test launch_with_invalid_settings_fails() fail {
  launch(ProtocolSettings { ..good(), fee_bps: 20_000 })
}

test launch_with_foreign_value_fails() fail {
  launch(constr_data(0, [i_data(42)]))
}

fn propose(new_current: Data, next: Data, next_apply: Int) -> Bool {
  let input = Input {
    output_reference: seed_ref(),
    output: settings_output(good()),
  }
  let out = Output {
    ..settings_output(new_current),
    datum: InlineDatum(
      SettingsDatum {
        current: new_current,
        next: Some(next),
        next_apply: Some(next_apply),
      },
    ),
  }
  reference_spend(
    VerificationKey(proposer),
    VerificationKey(applier),
    1000,
    Some(SettingsDatum { current: good(), next: None, next_apply: None }),
    Propose { out_ix: 0 },
    seed_ref(),
    Transaction {
      ..placeholder,
      inputs: [input],
      outputs: [out],
      validity_range: interval.between(1000, 2000),
      extra_signatories: [proposer],
    },
    validate_datum,
  )
}

fn apply_at(now: Int) -> Bool {
  let changed: Data = ProtocolSettings { ..good(), fee_bps: 0 }
  let pending = SettingsDatum {
    current: good(),
    next: Some(changed),
    next_apply: Some(10_000),
  }
  let input = Input {
    output_reference: seed_ref(),
    output: Output { ..settings_output(good()), datum: InlineDatum(pending) },
  }
  reference_spend(
    VerificationKey(proposer),
    VerificationKey(applier),
    1000,
    Some(pending),
    Apply { out_ix: 0 },
    seed_ref(),
    Transaction {
      ..placeholder,
      inputs: [input],
      outputs: [settings_output(changed)],
      validity_range: interval.between(now, now + 1000),
      extra_signatories: [applier],
    },
    validate_datum,
  )
}

test propose_a_new_value_succeeds() {
  propose(good(), ProtocolSettings { ..good(), fee_bps: 0 }, 3_000)
}

test propose_an_invalid_value_fails() fail {
  propose(good(), ProtocolSettings { ..good(), max_cap: 31 }, 3_000)
}

test propose_with_too_short_a_delay_fails() fail {
  propose(good(), ProtocolSettings { ..good(), fee_bps: 0 }, 2_999)
}

test apply_after_delay_succeeds() {
  apply_at(10_000)
}

test apply_before_delay_fails() fail {
  apply_at(5_000)
}

/// The only way to change `current` is Apply of a matured proposal; Propose
/// may not touch it. This is the library's rule, checked against our datum.
test propose_cannot_change_current() fail {
  let changed: Data = ProtocolSettings { ..good(), fee_bps: 0 }
  propose(changed, changed, 3_000)
}

// ------------------------------------------------- read: reference input

test read_returns_current_settings() {
  let tx = Transaction {
    ..placeholder,
    reference_inputs: [
      Input { output_reference: seed_ref(), output: settings_output(good()) },
    ],
  }
  read(tx, policy, token) == good()
}
