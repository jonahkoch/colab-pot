# Protocol settings

One protocol-wide instance of ContractsLibrary's **Settings** contract holds the
coLab Pot Protocol settings. Canvas transactions read it as a **reference
input**; nothing in the protocol spends it except the Settings lifecycle below.

The contract logic (launch, propose, delayed apply, close) is ContractsLibrary's,
unchanged: `contracts_library/settings/reference` from
[`contracts-library-aiken`](https://github.com/input-output-hk/contracts-library-aiken)
v0.2.0 on-chain, and `@contracts-library/meshjs` 0.2.0 parts off-chain. Its full
specification and threat model are ContractsLibrary's
[`docs/settings/spec.md`](https://github.com/input-output-hk/contracts-library/blob/main/docs/settings/spec.md).
This document covers only what coLab Pot adds.

## Actors

| Actor    | Credential     | Powers                                                |
|----------|----------------|-------------------------------------------------------|
| Applier  | `apply_auth`   | Launch, apply a matured proposal, close               |
| Proposer | `propose_auth` | Propose a new value (overwrites any pending proposal) |
| Canvas   | none           | Reads `current` as a reference input                  |

For the hackathon both credentials are the deploying team's payment keys.

## Assets

- **Settings NFT**: policy = the `protocol_settings` script hash, name
  `settings`. Minted once at launch (one-shot, keyed by `seed_utxo`); it marks
  the Settings UTxO.

## Validator: `protocol_settings`

`on-chain/validators/protocol_settings.ak`. Same parameters, datum and
redeemers as ContractsLibrary's `settings_typed`; the only difference is the
`validate_datum` predicate.

- **Parameters**: `seed_utxo`, `propose_auth`, `apply_auth`, `apply_delay`
  (ms), `settings_token_name`.
- **Datum**: `SettingsDatum { current, next: Option, next_apply: Option<Int> }`.
- **Redeemers**: spend `Propose { out_ix } | Apply { out_ix } | Close`; mint
  `Mint { out_ix } | Burn`.

### The value: `ProtocolSettings`

`on-chain/lib/colab/settings.ak`, mirrored in `off-chain/src/settings.ts`.

| Field                    | Type                 | Launch value                              | Admissible                     |
|--------------------------|----------------------|-------------------------------------------|--------------------------------|
| `allowed_payment_assets` | `List<PaymentAsset>` | tADA; plus USDCx on preprod (ADR 0003)    | non-empty, no repeats          |
| `max_cap`                | `Int`                | 30                                        | 1 ..= 30 (2^30 Shares, ADR 0001) |
| `claim_request_deposit`  | `Int` (lovelace)     | 2,000,000                                 | > 0                            |
| `fee_bps`                | `Int`                | 100 (1%)                                  | 0 ..= 10,000                   |
| `fee_address`            | `Address`            | the deployer's address                    | any                            |

`PaymentAsset { policy_id, asset_name }`; ADA is `("", "")`. USDCx on preprod is
policy `31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66`, name
`USDCx` (fingerprint `asset1ejelsh8crza8dyghxzsjhkjqutzr7q3dnregng`).

`validate_datum` soft-casts the value to `ProtocolSettings` and checks the
"Admissible" column. Launch, Propose and Apply all run it, so an inadmissible
value can never become `current` or `next`.

## Transactions

- **Launch** (applier signs): spends `seed_utxo`, mints the NFT, locks it with
  `{ current: settings, next: None, next_apply: None }`.
- **Propose** (proposer signs): rewrites only `next` and `next_apply`, with
  `next_apply ≥ validity upper bound + apply_delay`. `current` must not change.
- **Apply** (applier signs): valid from `next_apply`; `current := next`, pending
  pair cleared.
- **Close** (applier signs): burns the NFT. Irreversible; not used by coLab Pot.
- **Read** (any Canvas transaction): the Settings UTxO as a reference input.
  On-chain, `colab/settings.read(tx, settings_policy, settings_token_name)`
  returns `current`. The policy and token name must be **parameters** of the
  reading validator, never datum or redeemer data.

## Invariants

1. Exactly one Settings UTxO ever exists for an instance (one-shot NFT).
2. `current` changes only by Apply, and only to a value proposed at least
   `apply_delay` earlier.
3. `current` and `next` are always admissible `ProtocolSettings`.
4. Reading the settings never spends the Settings UTxO.

## Tests

- `on-chain/lib/colab/settings.test.ak`: admissibility (accept/reject each
  field, property tests on the cap), and the library's launch / propose /
  apply rules run against our predicate.
- `off-chain/src/settings.test.ts`: encoding round-trips, launch values, the
  off-chain mirror of the predicate.
- `off-chain/src/settings.integration.test.ts` (Yaci devnet): deploy, read
  every setting back through a reference input, reject an inadmissible
  proposal, propose then apply after the delay.
