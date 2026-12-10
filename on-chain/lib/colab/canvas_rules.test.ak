use aiken/collection/list
use aiken/fuzz
use aiken/primitive/bytearray
use cardano/address.{Address, Script, from_script, from_verification_key}
use cardano/assets.{Assets}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use colab/canvas_rules.{
  CanvasDatum, Open, Sold, canvas_id, is_valid_new_canvas, nft_name,
  share_allotment, share_name, state_name, total_shares, validate_open,
}
use colab/settings.{PaymentAsset, ProtocolSettings}
use contracts_library/settings/types.{SettingsDatum}

// ----------------------------------------------------------------- fixtures

const own = #"cacacacacacacacacacacacacacacacacacacacacacacacacacacaca"

const settings_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const settings_token = "settings"

const creator = #"11111111111111111111111111111111111111111111111111111111"

const stranger = #"22222222222222222222222222222222222222222222222222222222"

const usdcx_policy = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

fn ada() -> PaymentAsset {
  PaymentAsset { policy_id: "", asset_name: "" }
}

fn usdcx() -> PaymentAsset {
  PaymentAsset { policy_id: usdcx_policy, asset_name: "USDCx" }
}

fn protocol() -> ProtocolSettings {
  ProtocolSettings {
    allowed_payment_assets: [ada()],
    max_cap: 30,
    claim_request_deposit: 2_000_000,
    fee_bps: 100,
    fee_address: from_verification_key(stranger),
  }
}

fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
    output_index: 3,
  }
}

/// The fields of an `Open` datum, as a one-constructor record so tests can
/// change one field with a record update.
type Fields {
  creator: ByteArray,
  seed_image: ByteArray,
  payment_asset: PaymentAsset,
  asking_price: Int,
  cap: Int,
  claims_made: Int,
  shares_minted: Int,
}

fn fields(cap: Int) -> Fields {
  Fields {
    creator,
    seed_image: "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy",
    payment_asset: ada(),
    asking_price: 100_000_000,
    cap,
    claims_made: 1,
    shares_minted: share_allotment(cap, 0),
  }
}

fn to_open(f: Fields) -> CanvasDatum {
  Open {
    creator: f.creator,
    seed_image: f.seed_image,
    payment_asset: f.payment_asset,
    asking_price: f.asking_price,
    cap: f.cap,
    claims_made: f.claims_made,
    shares_minted: f.shares_minted,
  }
}

fn datum(cap: Int) -> CanvasDatum {
  to_open(fields(cap))
}

fn identity() -> Assets {
  let id = canvas_id(seed())
  assets.from_asset(own, nft_name(id), 1)
    |> assets.add(own, state_name(id), 1)
}

fn state_output(d: CanvasDatum) -> Output {
  Output {
    address: from_script(own),
    value: assets.from_lovelace(3_000_000) |> assets.merge(identity()),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn open_mint(shares: Int) -> Assets {
  identity()
    |> assets.add(own, share_name(canvas_id(seed())), shares)
}

/// A well-formed Open of a Canvas with cap `cap`.
fn open_tx(cap: Int) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: seed(),
        output: Output {
          address: from_verification_key(creator),
          value: assets.from_lovelace(50_000_000),
          datum: NoDatum,
          reference_script: None,
        },
      },
    ],
    outputs: [state_output(datum(cap))],
    mint: open_mint(share_allotment(cap, 0)),
    extra_signatories: [creator],
  }
}

fn open(tx: Transaction) -> Bool {
  validate_open(tx, own, protocol(), seed(), 0)
}

// ------------------------------------------------- arithmetic

test total_is_two_to_the_cap() {
  total_shares(30) == 1_073_741_824 && total_shares(1) == 2
}

test creator_takes_half() {
  share_allotment(30, 0) * 2 == total_shares(30)
}

test last_claim_is_one_share() {
  share_allotment(30, 29) == 1 && share_allotment(1, 0) == 1
}

test allotment_past_the_cap_fails() fail {
  share_allotment(3, 3) == 1
}

/// Over a full run the allotments sum to 2^cap - 1: the Unclaimed tail is
/// exactly one Share, and each Claim is half of what is left.
test allotments_sum_to_all_but_one(cap via fuzz.int_between(1, 30)) {
  let claims = list.range(0, cap - 1)
  let sum = list.foldl(claims, 0, fn(i, acc) { acc + share_allotment(cap, i) })
  sum == total_shares(cap) - 1 && list.all(
    claims,
    fn(i) {
      let claimed_before = list.foldl(
        list.range(0, i - 1),
        0,
        fn(j, acc) { acc + share_allotment(cap, j) },
      )
      share_allotment(cap, i) * 2 == total_shares(cap) - claimed_before
    },
  )
}

/// Same vector as off-chain/src/canvas.test.ts: off- and on-chain agree.
test canvas_id_matches_off_chain() {
  canvas_id(seed()) == #"269919c5fd1b17eb6177a1290b4ef49f0d177ef37202bde4276bd780"
}

test canvas_ids_differ_by_output_index() {
  canvas_id(seed()) != canvas_id(OutputReference { ..seed(), output_index: 4 })
}

test asset_names_fit_32_bytes() {
  let id = canvas_id(seed())
  and {
    bytearray.length(nft_name(id)) == 32,
    bytearray.length(state_name(id)) == 32,
    bytearray.length(share_name(id)) == 32,
  }
}

test output_index_above_255_fails() fail {
  canvas_id(OutputReference { ..seed(), output_index: 256 }) != ""
}

// ------------------------------------------------- is_valid_new_canvas

test new_canvas_with_max_cap_is_valid() {
  is_valid_new_canvas(datum(30), protocol())
}

test new_canvas_with_cap_one_is_valid() {
  is_valid_new_canvas(datum(1), protocol())
}

test cap_above_settings_max_is_invalid() {
  !is_valid_new_canvas(
    datum(30),
    ProtocolSettings { ..protocol(), max_cap: 29 },
  )
}

test cap_zero_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(1), cap: 0, shares_minted: 1 }),
    protocol(),
  )
}

test cap_31_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(30), cap: 31, shares_minted: 1_073_741_824 }),
    protocol(),
  )
}

test disallowed_payment_asset_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(5), payment_asset: usdcx() }),
    protocol(),
  )
}

test allowed_usdcx_is_valid() {
  is_valid_new_canvas(
    to_open(Fields { ..fields(5), payment_asset: usdcx() }),
    ProtocolSettings { ..protocol(), allowed_payment_assets: [ada(), usdcx()] },
  )
}

test zero_price_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(5), asking_price: 0 }),
    protocol(),
  )
}

test empty_seed_image_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(5), seed_image: "" }),
    protocol(),
  )
}

test claims_made_not_one_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(5), claims_made: 0 }),
    protocol(),
  )
}

test wrong_shares_minted_is_invalid() {
  !is_valid_new_canvas(
    to_open(Fields { ..fields(5), shares_minted: 32 }),
    protocol(),
  )
}

test sold_is_never_a_new_canvas() {
  !is_valid_new_canvas(
    Sold { payment_asset: ada(), funds_left: 1, shares_left: 1 },
    protocol(),
  )
}

// ------------------------------------------------- validate_open: accept

test open_succeeds() {
  open(open_tx(30))
}

test open_any_cap_succeeds(cap via fuzz.int_between(1, 30)) {
  open(open_tx(cap))
}

// ------------------------------------------------- validate_open: reject

test open_without_seed_fails() {
  !open(Transaction { ..open_tx(10), inputs: [] })
}

test open_with_other_seed_fails() {
  // The tokens are named after seed(), but the policy is told another seed.
  !validate_open(
    open_tx(10),
    own,
    protocol(),
    OutputReference { ..seed(), output_index: 0 },
    0,
  )
}

test open_without_creator_signature_fails() {
  !open(Transaction { ..open_tx(10), extra_signatories: [stranger] })
}

test open_minting_too_many_shares_fails() {
  !open(
    Transaction { ..open_tx(10), mint: open_mint(share_allotment(10, 0) + 1) },
  )
}

test open_minting_all_shares_fails() {
  // Shares and datum agree on 2^cap, but that is not the Creator's allotment.
  let tx = open_tx(10)
  !open(
    Transaction {
      ..tx,
      outputs: [
        state_output(to_open(Fields { ..fields(10), shares_minted: 1024 })),
      ],
      mint: open_mint(1024),
    },
  )
}

test open_minting_a_second_nft_fails() {
  let tx = open_tx(10)
  !open(
    Transaction {
      ..tx,
      mint: tx.mint |> assets.add(own, nft_name(canvas_id(seed())), 1),
    },
  )
}

test open_minting_an_extra_token_fails() {
  let tx = open_tx(10)
  !open(Transaction { ..tx, mint: tx.mint |> assets.add(own, "extra", 1) })
}

test open_with_disallowed_payment_asset_fails() {
  let tx = open_tx(10)
  !open(
    Transaction {
      ..tx,
      outputs: [
        state_output(to_open(Fields { ..fields(10), payment_asset: usdcx() })),
      ],
    },
  )
}

test open_with_cap_above_max_fails() {
  !validate_open(
    open_tx(30),
    own,
    ProtocolSettings { ..protocol(), max_cap: 20 },
    seed(),
    0,
  )
}

test open_state_at_wrong_address_fails() {
  !open(
    Transaction {
      ..open_tx(10),
      outputs: [
        Output {
          ..state_output(datum(10)),
          address: from_verification_key(creator),
        },
      ],
    },
  )
}

test open_state_with_stake_credential_fails() {
  !open(
    Transaction {
      ..open_tx(10),
      outputs: [
        Output {
          ..state_output(datum(10)),
          address: Address {
            payment_credential: Script(own),
            stake_credential: Some(
              address.Inline(address.VerificationKey(creator)),
            ),
          },
        },
      ],
    },
  )
}

test open_state_without_nft_fails() {
  let out = state_output(datum(10))
  !open(
    Transaction {
      ..open_tx(10),
      outputs: [
        Output {
          ..out,
          value: assets.from_lovelace(3_000_000)
            |> assets.add(own, state_name(canvas_id(seed())), 1),
        },
      ],
    },
  )
}

test open_state_with_extra_shares_fails() {
  let out = state_output(datum(10))
  !open(
    Transaction {
      ..open_tx(10),
      outputs: [
        Output {
          ..out,
          value: out.value |> assets.add(own, share_name(canvas_id(seed())), 1),
        },
      ],
    },
  )
}

test open_state_without_datum_fails() fail {
  open(
    Transaction {
      ..open_tx(10),
      outputs: [Output { ..state_output(datum(10)), datum: NoDatum }],
    },
  )
}

test open_with_missing_state_output_fails() fail {
  validate_open(open_tx(10), own, protocol(), seed(), 1)
}

// ------------------------------------------------- reading Protocol settings

test settings_read_from_reference_input() {
  let tx = Transaction {
    ..open_tx(30),
    reference_inputs: [
      Input {
        output_reference: OutputReference { ..seed(), output_index: 9 },
        output: Output {
          address: from_script(settings_policy),
          value: assets.from_lovelace(5_000_000)
            |> assets.add(settings_policy, settings_token, 1),
          datum: InlineDatum(
            SettingsDatum { current: protocol(), next: None, next_apply: None },
          ),
          reference_script: None,
        },
      },
    ],
  }
  validate_open(
    tx,
    own,
    settings.read(tx, settings_policy, settings_token),
    seed(),
    0,
  )
}
