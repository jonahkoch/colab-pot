# Canvas

A **Canvas** is the shared project people contribute to and that is sold as one
thing. Its ownership is split into **Shares** on a Halving schedule (ADR 0001).
This document covers the `canvas` script and the **Open** action (ticket 03).
Claim, Raise price, Cancel, Buy and Redeem are added by tickets 04 to 07 and
extend this document.

## Actors

| Actor   | Credential               | Powers (so far)                          |
|---------|--------------------------|------------------------------------------|
| Creator | payment key (`creator`)  | Opens a Canvas and takes the first Claim |

## Assets

One script, `canvas`, is the minting policy of every Canvas token, so every
Canvas token has the same policy id (the script hash). A Canvas is told apart by
its **Canvas id**:

```
canvas_id = blake2b_224(output_index as 1 byte ++ transaction_id)   -- of the seed UTxO
```

The seed's output index must be 0..255. Every asset name is a 4-byte prefix
plus the 28-byte Canvas id (32 bytes, the ledger limit):

| Token        | Name                 | Supply                       | Where it lives                         |
|--------------|----------------------|------------------------------|----------------------------------------|
| Canvas NFT   | `"Cnvs" ++ canvas_id` | exactly 1                    | state UTxO until a Sale, then the Buyer |
| State token  | `"Stat" ++ canvas_id` | exactly 1                    | always the state UTxO                  |
| Share        | `"Shrs" ++ canvas_id` | `shares_minted`, at most 2^cap − 1 | holders' wallets                 |

The Canvas NFT carries CIP-25 (label 721, version 2) metadata minted with it:
`name`, `image = ipfs://<seed CID>` (split into 64-byte strings), `mediaType`,
`description`.

**Why one script instead of a policy per Canvas.** SPEC.md describes a minting
policy "per Canvas, keyed by a seed UTxO". Here the seed is a redeemer value and
the key is the asset name, not a script parameter. Uniqueness is the same: the
policy only mints `…canvas_id(seed)` tokens in a transaction that spends `seed`,
and a UTxO can be spent once. In exchange every Canvas shares one policy id and
one script address, so the Canvas list is one address query and later actions
can share one reference script.

## Validator: `canvas`

`on-chain/validators/canvas.ak`, rules in `on-chain/lib/colab/canvas_rules.ak`.

- **Parameters**: `settings_policy`, `settings_token_name`: the Protocol
  settings instance (see [`protocol-settings.md`](protocol-settings.md)), read
  as a reference input with `colab/settings.read`.
- **State UTxO address**: the script's payment credential, no stake credential.
- **Datum** (inline):
  - `Open { creator, seed_image, payment_asset, asking_price, cap, claims_made, shares_minted }`
    where `seed_image` is the seed image's IPFS CID (UTF-8 bytes).
  - `Sold { payment_asset, funds_left, shares_left }` (the Vault, ticket 06).
- **Mint redeemer**: `OpenCanvas { seed: OutputReference, state_output: Int }`.
- **Spend**: no spending action yet; every spend fails. (Ticket 04 adds Claim.
  The script hash changes then, so Canvases opened under this version stay
  locked: devnet / test only.)

### Rule: Open (`validate_open`)

The transaction must:

1. spend `seed`;
2. mint under the `canvas` policy exactly `{Cnvs…: 1, Stat…: 1, Shrs…: shares_minted}`
   named after `canvas_id(seed)`, and nothing else under this policy;
3. have, at `outputs[state_output]`, the state UTxO: the script address with no
   stake credential, no reference script, ADA plus exactly the Canvas NFT and
   the state token, and an inline `Open` datum such that, with the current
   Protocol settings:
   - `payment_asset` ∈ `allowed_payment_assets`,
   - `1 ≤ cap ≤ max_cap`,
   - `asking_price > 0`, `seed_image ≠ ""`,
   - `claims_made = 1` and `shares_minted = 2^(cap−1)`;
4. be signed by `creator`.

The Creator's 2^(cap−1) Shares go wherever the Creator chooses (they sign); the
off-chain builder sends them to the Creator's address.

## Transaction: Open

| Inputs              | Reference inputs | Mint                                   | Outputs                                                    |
|---------------------|------------------|----------------------------------------|------------------------------------------------------------|
| seed (Creator's), fees | Settings UTxO | Canvas NFT 1, state token 1, Shares 2^(cap−1) | state UTxO (3 ADA + NFT + state token, `Open` datum); Shares → Creator; change |

Off-chain: `openCanvasParts` in `off-chain/src/canvas.ts`; `openCanvasErrors`
checks the same rules before building. The seed image is pinned to IPFS first
through a configurable endpoint (`off-chain/src/ipfs.ts`); only its CID goes on
chain.

## Invariants

- **One Canvas per seed.** Tokens of a Canvas id can only be minted in the
  transaction that spends its seed, so no Canvas can be opened twice.
- **Total supply is 2^cap.** The Creator holds exactly half after Open; no other
  Shares exist yet.
- **One state token, one Canvas NFT**, both locked in the state UTxO at Open.
- **Only allowed Payment assets and caps** (per the Protocol settings at Open).
- Leaving the cap open means cap = 30 (2^30 = 1,073,741,824 Shares).

## Tests

- Aiken: `on-chain/lib/colab/canvas_rules.test.ak`: Halving arithmetic (a property
  test over every cap), the Canvas id (a vector shared with the off-chain
  tests), and accept / reject cases for Open.
- Devnet e2e: `off-chain/src/canvas.integration.test.ts`: open with cap 4 and
  with the cap left open; rejected: a disallowed Payment asset, cap 31, a second
  Open of the same Canvas.
