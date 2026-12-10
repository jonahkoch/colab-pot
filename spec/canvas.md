# Canvas

A **Canvas** is the shared project people contribute to and that is sold as one
thing. Its ownership is split into **Shares** on a Halving schedule (ADR 0001).
This document covers the `canvas` script, the **Open** action (ticket 03), and
Claim requests and the **Claim** action (ticket 04), **Raise price** and
**Cancel** (ticket 05), **Buy** / Buyout (ticket 06), and **Redeem**
(ticket 07).

## Actors

| Actor   | Credential               | Powers (so far)                          |
|---------|--------------------------|------------------------------------------|
| Creator | payment key (`creator`)  | Opens a Canvas and takes the first Claim; approves Claims (its own too) |
| Contributor | payment-key address (`claimant`) | Requests a Claim for a Contribution; withdraws its own request |
| Buyer   | none (anyone; the Creator too, as a Buyout) | Buys an Open Canvas at its Asking price |
| Share holder | none (whoever holds Shares) | After a Sale, returns Shares for a pro-rata cut of the Vault |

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
| State token  | `"Stat" ++ canvas_id` | exactly 1                    | always the state UTxO (the Vault after a Sale); burned at Cancel or the last Redemption |
| Share        | `"Shrs" ++ canvas_id` | `shares_minted`, at most 2^cap − 1; after a Sale, `shares_left` | holders' wallets; burned when redeemed |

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
  as a reference input with `colab/settings.read`; `claim_request_hash`: the
  hash of the `claim_request` script (below), whose requests a Claim consumes.
  Off-chain, `canvasScript` takes it from the same blueprint.
- **State UTxO address**: the script's payment credential, no stake credential.
- **Datum** (inline):
  - `Open { creator, seed_image, payment_asset, asking_price, cap, claims_made, shares_minted }`
    where `seed_image` is the seed image's IPFS CID (UTF-8 bytes).
  - `Sold { payment_asset, funds_left, shares_left }`: the Vault, after a Sale.
- **Mint redeemer**: `OpenCanvas { seed: OutputReference, state_output: Int }` (0)
  | `ClaimShares` (1) | `CancelCanvas { canvas_id }` (2) | `RedeemShares { canvas_id }` (3).
- **Spend redeemer**: `Claim` (0) | `RaisePrice { new_price, state_output }` (1)
  | `Cancel` (2) | `Buy { vault_output }` (3) | `Redeem { vault_output }` (4).
  `Claim` must stay index 0: the ClaimShares mint recognises a Claim spend by
  its encoding.
- Ticket 07 changed the script (new redeemers), so Canvases opened under
  ticket 06's script stay locked: devnet / test only.
- Ticket 04 changed the script (a new parameter and the spend rules), so
  Canvases opened under ticket 03's script stay locked: devnet / test only.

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

### Rule: ClaimShares (`validate_claim_mint`)

The transaction spends an input at this script's address with the spend
redeemer `Claim`. The Claim rule fixes exactly what is minted.

### Rule: Claim (`validate_claim`)

Spending a state UTxO with `Claim`. The transaction must:

1. find the Canvas `Open` with `claims_made < cap` (so no Claim past the cap,
   and none after a Sale, when the datum is `Sold`);
2. be signed by `creator`;
3. spend **exactly one** input at the `claim_request` script, with an inline
   `ClaimRequest` datum for this Canvas (`canvas_policy` = this script,
   `canvas_id` = the tail of the state token the input holds) and at least
   the Protocol settings' `claim_request_deposit` in lovelace;
4. mint under this policy exactly `{Shrs…: 2^(cap − 1 − claims_made)}` and
   nothing else;
5. pay at least those Shares to an output at the request's `claimant` address;
6. carry the state UTxO forward: exactly one output holding this Canvas's
   state token, at the same address, with no reference script, the same tokens
   (Canvas NFT and state token), at least the same lovelace, and the inline
   datum `Open { …same fields, claims_made + 1, shares_minted + allotment }`.

The Creator may approve their own request: Claiming again needs a
Contribution like any other Claim.

## Validator: `claim_request`

`on-chain/validators/claim_request.ak`, rules in `on-chain/lib/colab/requests.ak`.
Not parameterized: one address holds every Canvas's Claim requests.

- **Datum** (inline) `ClaimRequest { canvas_policy, canvas_id, contribution,
  parent, claimant }`: the Canvas (policy id and id), the Contribution's IPFS
  CID, the CID of the image it remixes (the seed image or another
  Contribution), and the claimant's address. Contribution and parent form the
  remix tree.
- **Lovelace**: the Protocol settings' `claim_request_deposit`, raised to the
  request output's min-UTxO when that is higher (a 2 ADA deposit is ~0.02 ADA
  short for a base-address claimant). All of it goes back to the claimant.
- **Redeemer** `RequestAction = Withdraw | Consume`.

### Rule: Withdraw (`validate_withdraw`)

The claimant's payment key signs. A claimant at a script address can't
withdraw; the off-chain builder refuses to make such a request.

### Rule: Consume (`validate_consume`)

1. No other input of the transaction is at this script (one request per
   transaction, so one refund can't be counted twice);
2. the transaction mints Shares of the request's Canvas (`canvas_policy`,
   `Shrs ++ canvas_id`), which only that Canvas's Claim can do;
3. an output at the `claimant` address holds at least the lovelace the
   request holds (the deposit comes back).

## Transaction: Open

| Inputs              | Reference inputs | Mint                                   | Outputs                                                    |
|---------------------|------------------|----------------------------------------|------------------------------------------------------------|
| seed (Creator's), fees | Settings UTxO | Canvas NFT 1, state token 1, Shares 2^(cap−1) | state UTxO (3 ADA + NFT + state token, `Open` datum); Shares → Creator; change |

Off-chain: `openCanvasParts` in `off-chain/src/canvas.ts`; `openCanvasErrors`
checks the same rules before building. The seed image is pinned to IPFS first
through a configurable endpoint (`off-chain/src/ipfs.ts`); only its CID goes on
chain.

## Transaction: Request a Claim

| Inputs | Reference inputs | Mint | Outputs |
|--------|------------------|------|---------|
| Contributor's, fees | — | — | request UTxO at `claim_request` (deposit, `ClaimRequest` datum); change |

Off-chain: `requestClaimParts` (`off-chain/src/claims.ts`); `requestClaimErrors`
checks the Canvas is Open and below its cap, and that a Contribution and parent
are given. The Contribution is pinned to IPFS first.

## Transaction: Withdraw a Claim request

| Inputs | Mint | Outputs | Signers |
|--------|------|---------|---------|
| request (`Withdraw`), fees | — | change (deposit back) | claimant |

Off-chain: `withdrawRequestParts`.

## Transaction: Claim (Creator approves)

| Inputs | Reference inputs | Mint | Outputs | Signers |
|--------|------------------|------|---------|---------|
| state UTxO (`Claim`), request (`Consume`), Creator's fees | Settings UTxO | Shares 2^(cap−1−claims_made) (`ClaimShares`) | state UTxO (same value, datum +1 Claim); claimant: deposit + Shares; change | Creator |

The transaction's metadata (label **6700**) also records the Claim, `{ canvas, claim, shares,
contribution, parent, claimant }`, which explorers can display. No validator checks that metadata, so the app never
relies on it. `getClaimHistory` reconstructs each Claim from chain data alone (ticket 08). It reads every
transaction that moved the Canvas's state token. A transaction counts as a Claim when it spends an `Open` state
whose `claims_made = n` into one whose `claims_made = n + 1`, and consumes exactly one Claim request for this Canvas.
The record takes the Shares from the change in `shares_minted`, and the Contribution, parent and claimant from
that request. The approver is the Creator, since the Claim rule requires the Creator's signature (`claimRecordFromTx`).

Off-chain: `claimParts`, `claimErrors`, `listClaimRequests`, `getClaimHistory`,
`remixTree`.

## Transaction: Raise price

The Creator signs; the Canvas is Open; the state UTxO continues at
`state_output` with the same address, tokens and at least the same ADA, and the
same `Open` datum except `asking_price = new_price`, where
`new_price >= asking_price` (the price never goes down). Nothing is minted or
burned under the Canvas policy. Off-chain: `raisePriceParts`.

## Transaction: Cancel

Only while Open. The Creator signs; the state UTxO is spent with `Cancel` and
the mint runs `CancelCanvas`, burning the Canvas NFT, the state token and all
`shares_minted` Shares. Every Share must be returned first, so a Canvas can be
cancelled for free only when no one else still holds Shares. Off-chain:
`cancelParts`.

## Transaction: Buy (and Buyout)

| Inputs | Reference inputs | Mint | Outputs | Signers |
|--------|------------------|------|---------|---------|
| state UTxO (`Buy`), Buyer's funds and fees | Settings UTxO | — | Vault (state token, the state UTxO's lovelace, `asking_price − fee` of the Payment asset, `Sold` datum); fee → `fee_address` (inline datum = Canvas id); Canvas NFT → Buyer; change | none |

Rule (`validate_buy`): the Canvas is `Open`; with
`fee = asking_price × fee_bps ÷ 10,000` (rounded down, `fee_bps` from the
Protocol settings read at the Sale), the transaction must

1. continue the state UTxO as the Vault at `outputs[vault_output]`: the same
   address, no reference script, holding exactly the state token plus the
   Payment asset it held grown by `asking_price − fee` (for tADA: exactly its
   lovelace plus that; otherwise at least its lovelace), and the inline datum
   `Sold { payment_asset, funds_left: asking_price − fee, shares_left: shares_minted }`.
   So the Canvas NFT must leave the script, and Claims close (the Claim rule
   refuses a `Sold` datum);
2. when `fee > 0`, pay at least `fee` of the Payment asset to `fee_address` in
   an output whose inline datum is the Canvas id, so one fee output can't
   serve two Sales in one transaction;
3. mint or burn nothing under the Canvas policy (the NFT is not burned).

Anyone may buy and no signature is needed: where the Canvas NFT goes is up to
the Buyer, who builds and pays for the transaction. A **Buyout** is the same
action with the Creator as Buyer; the Creator's own Shares redeem like anyone
else's. The Vault's `funds_left` is the price minus the fee, which differs
from SPEC.md's `funds_left = asking_price`: ticket 06 moved the 1% fee out of
the Asking price. With tADA, a fee below the minimum UTxO is rounded up by the
off-chain builder (`FEE_OUTPUT_MIN_LOVELACE`, 2 tADA), paid by the Buyer.

Off-chain: `buyParts`, `buyErrors`, `saleFee`, `saleSplit` (`off-chain/src/canvas.ts`).

## Transaction: Redeem

| Inputs | Reference inputs | Mint | Outputs | Signers |
|--------|------------------|------|---------|---------|
| Vault (`Redeem { vault_output }`), the holder's Shares and fees | — | `RedeemShares { canvas_id }`: −x Shares (and −1 state token on the last Redemption) | the Vault less the payout (not on the last Redemption); the payout → holder (change) | none |

With the Vault's `Sold { payment_asset, funds_left, shares_left }` datum and
x Shares returned, the payout is

```
payout = floor(funds_left × x ÷ shares_left)      -- = funds_left when x = shares_left
```

Spend rule (`validate_redeem`): the Vault holds a `Sold` datum, and the
transaction must

1. burn x of this Canvas's Shares, 0 < x ≤ `shares_left`, and nothing else
   under the Canvas policy, except that it burns the state token too exactly
   when x = `shares_left`;
2. unless x = `shares_left`, continue the Vault at `outputs[vault_output]`: the
   same address, no reference script, exactly the state token plus the
   Payment asset it held less `payout` (for tADA: exactly its lovelace less
   `payout`; otherwise at least its lovelace), and the inline datum
   `Sold { payment_asset, funds_left − payout, shares_left − x }`.

Mint rule (`validate_redeem_mint`, `RedeemShares { canvas_id }`): the
transaction spends an input at the Canvas script holding that Canvas's state
token with a `Sold` datum, and burns exactly what rule 1 allows for its
`shares_left`. It reads the Vault itself rather than trusting the spend,
because it may burn the state token. Spending the Vault also runs
`validate_redeem`, the only spend rule a `Sold` datum passes, which checks
the payout.

Anyone holding Shares may redeem, any number of them, with no deadline. No
signature is needed: whoever returns the Shares builds the transaction and
takes the payout as change. Each payout rounds down, so the rounding dust
stays in the Vault; the last Redemption (x = `shares_left`) takes everything
left, the dust and the Vault's own lovelace included, and closes the Vault.
One Redemption per transaction: the Canvas policy has one mint redeemer per
transaction, and it names one Canvas.

Off-chain: `redemptionPayout`, `redeemErrors`, `redeemParts`, `holdingsIn`,
`getHoldings` (`off-chain/src/canvas.ts`). Frontend: My Shares
(`frontend/src/canvas/MyShares.tsx`).

## Invariants

- **One Canvas per seed.** Tokens of a Canvas id can only be minted in the
  transaction that spends its seed, so no Canvas can be opened twice.
- **Total supply is 2^cap.** The Creator holds exactly half after Open; no other
  Shares exist yet.
- **One state token, one Canvas NFT**, both locked in the state UTxO at Open.
- **Only allowed Payment assets and caps** (per the Protocol settings at Open).
- Leaving the cap open means cap = 30 (2^30 = 1,073,741,824 Shares).
- **Halving.** Claim number k (0 = the Creator's at Open) mints exactly
  2^(cap − 1 − k) Shares; after the cap-th Claim, `shares_minted` = 2^cap − 1
  and no Claim can take the last Share (the Unclaimed tail).
- **Only the Creator approves Claims**, and only for a request of that Canvas.
- **A deposit goes back only to its claimant**: on approval (Consume) or by
  the claimant's own withdrawal.
- **One Sale.** Buy needs an `Open` datum and leaves `Sold`, so a Canvas is
  sold at most once, Claims stop at the Sale, and `shares_left` is fixed at the
  `shares_minted` of that moment.
- **The Vault holds what Share holders are owed**: exactly `funds_left` of the
  Payment asset (plus the state UTxO's own lovelace when it isn't tADA).
- **Redemptions pay out exactly the Vault.** Whatever the order and size of
  Redemptions, their payouts add up to the `funds_left` of the Sale; no
  payout before the last exceeds its exact pro-rata cut of what is left, and
  the last takes the rounding dust. Only after a Sale (`Sold` datum).

## Tests

- Aiken: `on-chain/lib/colab/canvas_rules.test.ak`: Halving arithmetic (a property
  test over every cap), the Canvas id (a vector shared with the off-chain
  tests), and accept / reject cases for Open.
- Devnet e2e: `off-chain/src/canvas.integration.test.ts`: open with cap 4 and
  with the cap left open; rejected: a disallowed Payment asset, cap 31, a second
  Open of the same Canvas.
- Aiken: `on-chain/lib/colab/claim.test.ak`: a property test running a full
  run of Claims through `validate_claim` for every cap 1..30 (each accepted,
  allotments sum to 2^cap − 1, one Claim past the cap refused); accept / reject
  cases for Claim (no Creator signature, past the cap, after Sale, wrong
  allotment, wrong datum, tokens or lovelace taken from the state, Shares to
  someone else, no / two / foreign / under-deposit / fake requests),
  ClaimShares, Withdraw and Consume.
- Devnet e2e: `off-chain/src/claims.integration.test.ts`: request, approve
  (Shares and deposit to the claimant), the Creator Claims again, withdraw,
  the last Claim; rejected: no Creator signature, wrong allotment, past the
  cap, a withdrawal by someone else. Claim after Sale is covered by the Aiken
  tests.
- Aiken: `on-chain/lib/colab/buy.test.ak`: the fee arithmetic (1%, rounding
  down, never above the price), Buy and Buyout in tADA and in a stablecoin, at
  any price; rejected: paying less, recording less, no / short / misdirected /
  wrongly tagged fee, the wrong Payment asset, the NFT kept in the Vault or
  burned, the datum left `Open` or with wrong `shares_left`, the Vault moved,
  minting Shares, buying a `Sold` Canvas, two Sales sharing one Vault or one
  fee output.
- Devnet e2e: `off-chain/src/buy.integration.test.ts`: a Contributor's Claim,
  then a Buyer buys (Vault, fee output and NFT checked); rejected: paying less,
  skipping the fee, keeping the NFT in the Vault, buying a Sold Canvas; the
  Creator buys out a Canvas whose Shares are partly held by someone else.
- Aiken: `on-chain/lib/colab/redeem.test.ak`: property tests running random
  Redemption sequences (any order, any size, few or 2^30 Shares, tADA and a
  stablecoin) through both halves of the Redeem rule, checking every step is
  accepted, no early payout beats its pro-rata cut, and the total paid is
  exactly the Vault; accept / reject cases: partial, single-Share and last
  Redemptions; rejected: over-redeeming, redeeming before a Sale (spend and
  mint), taking more than the payout, wrong `funds_left` / `shares_left`,
  burning nothing, minting Shares, keeping the state token on the last
  Redemption or burning it early, burning another Canvas's Shares or extra
  tokens, moving the Vault, a mint without the Vault.
- Devnet e2e: `off-chain/src/redeem.integration.test.ts`: a Claim and a Sale,
  then a Contributor redeems 1 Share and then 3, and the Creator redeems the
  last 8, closing the Vault (state token burned, payouts add up to the
  Vault); rejected: redeeming before a Sale, taking more than the payout,
  taking the payout of more Shares than are burned, redeeming more Shares
  than held.
