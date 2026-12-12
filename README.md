# coLab Pot

Co-own what you make together. A Creator opens a **Canvas** on Cardano with a seed image, an Asking price in a stablecoin, and a Contributor cap. Ownership is split into **Shares** on a halving schedule: the Creator claims half, and each approved Contributor claims half of what is left. Anyone can buy the Canvas at the Asking price; the payment goes into a **Vault**, and every Share holder redeems their Shares for their pro-rata cut. The contracts enforce every rule, so no trusted party tallies or pays out.

Built for the Cardano DevX Hackathon (10–13 Dec 2026).

> **Try it live: https://colab-pot.vercel.app** (Cardano preprod; switch a CIP-30 wallet such as Eternl or Lace to preprod and fund it from the [testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet)).
>
> Status: complete for the hackathon. Every rule is enforced on chain, and the protocol is live on Cardano preprod with an end-to-end demo (below). A pitch is in [`docs/pitch/coLab-Pot-pitch.pdf`](docs/pitch/coLab-Pot-pitch.pdf).

## Team

- Jonah Koch (GitHub: [jonahkoch](https://github.com/jonahkoch); first scaffold commit authored as ojonah, same person)

## Stack

Generated with [cardano-init](https://github.com/input-output-hk/cardano-init) (first commit is the untouched scaffold).

| Role | Tool | Directory |
|------|------|-----------|
| On-chain | Aiken | `on-chain/` |
| Off-chain | MeshJS (TypeScript) | `off-chain/` |
| Devnet | Yaci DevKit | `devnet/` |
| Frontend | React + Vite, CIP-30 wallet connect | `frontend/` |
| Protocol settings | IOG ContractsLibrary Settings | `on-chain/validators/protocol_settings.ak` |
| Chain data / IPFS | Demeter (Blockfrost-compatible API), Pinata | — |

```
colab-pot/
├── on-chain/     Aiken validators → blueprint/plutus.json
├── off-chain/    MeshJS transaction builders (reads the blueprint)
├── devnet/       Yaci DevKit local chain + integration test
├── frontend/     React web app (theme tokens: frontend/src/theme.css)
├── blueprint/    CIP-57 blueprint (build output)
└── spec/         Protocol specification
```

## Deployed on preprod

Everything below is also in [`deployments/preprod.json`](deployments/preprod.json). The web app reads the Settings policy id from the committed `.env`.

| Item | Value |
|------|-------|
| Protocol settings policy id (ContractsLibrary Settings) | `e18b77e701b0b611f17a97dc1bfb30d47d28e1fff7759c0f07c94639` |
| Protocol settings address | `addr_test1wrsckal8qxctvy0302tacxlmxr28628pllmht8q0qly5vwgjtm46t` |
| Canvas policy id (Canvas NFT, state token, Shares) | `bebaed09fdb91dd9914579c39bf9bdceaf49399e4d6e4753ebd4fc53` |
| Canvas / Vault script address | `addr_test1wzlt4mgflku3mkv3g4uu8xlehh827jfenexku36na020c5ca466l6` |
| Claim request script hash | `2246f10ab9a09d4b045d355fd806f20e09ad520f0e512055faca22b3` |
| Claim request address | `addr_test1wq3ydug2hxsf6jcyt564lkqx7g8qnt2jpu89zgz4lt9z9vc4f5tc9` |
| Settings launch | [`a4e481e1d593…`](https://preprod.cardanoscan.io/transaction/a4e481e1d5936d10eb1d349a147c30d7b8ac5618835917a3a60c4887b5c5db5f) |

Settings at launch: tADA and USDCx (`31dde3db…bf66.USDCx`) allowed, max Contributor cap 30, 2 tADA Claim deposit, 1% protocol fee, changes only through propose → 1 hour delay → apply.

### End-to-end demo on preprod

A cap-4 Canvas (`58ae4aaf8999856fdf5cc4257441542ef1488c7dd25494cbbdc6636f`) priced at 300 tADA, driven by `off-chain/src/preprod.ts demo`:

| Step | Transaction |
|------|-------------|
| Creator opens the Canvas (8 of 16 Shares) | [`598b2916903f…`](https://preprod.cardanoscan.io/transaction/598b2916903fa7269bcc6dd43272d4bc551d2e314f1da250933f434b34eaca07) |
| Contributor A requests a Claim | [`5813deb019ce…`](https://preprod.cardanoscan.io/transaction/5813deb019ce42ab675af3aa85c05ed002eafea5028e84bd188fceb22e615c36) |
| Creator approves: A gets 4 Shares | [`488a41b18c24…`](https://preprod.cardanoscan.io/transaction/488a41b18c24b07873874211b7347a0eb17c91cbac17844b5990e887041f4add) |
| Contributor B requests a Claim (remix of A's image) | [`a24ae0a27a87…`](https://preprod.cardanoscan.io/transaction/a24ae0a27a878c003f8e497c12d791faa3994a68a8452c1165369632d3ec13b1) |
| Creator approves: B gets 2 Shares | [`02b466409e88…`](https://preprod.cardanoscan.io/transaction/02b466409e884f0f2d5de73890890dae391ffbefd265b804ba22c227d0f6c22b) |
| Buyer pays 300 tADA: NFT to the Buyer, 297 to the Vault, 3 to the fee address | [`7d66ab90f776…`](https://preprod.cardanoscan.io/transaction/7d66ab90f77651fe0f5e899d81386fa3ef85b41eb74ec687ec6948923a68a607) |
| A redeems 4 Shares | [`e1a904cc21b1…`](https://preprod.cardanoscan.io/transaction/e1a904cc21b12cc662d8e972c693e9963d8f4f0ca602577d98ee8db42e34a243) |
| B redeems 2 Shares | [`620e5927900d…`](https://preprod.cardanoscan.io/transaction/620e5927900d0d56283bf0d2f9bf70a85edb34fedd25353d6e06631cb3032d85) |
| Creator redeems the last 8 Shares; the Vault empties and its state token is burned | [`4739f3f6a5b4…`](https://preprod.cardanoscan.io/transaction/4739f3f6a5b4a0b1fb177686fd149364d61ffc6bbd1332ce128df04589fde3e4) |

To repeat it with your own throwaway wallet: put `DEMETER_API_KEY` and `MNEMONIC` in `off-chain/.env.local`, fund account 0 from the faucet, then in `off-chain/` run `npx tsx src/preprod.ts fund` and `npx tsx src/preprod.ts demo` (`deploy` launches a fresh Settings instance of your own).

## Run it

Prerequisites: Node 22, [just](https://just.systems), Aiken 1.1.24 (`npm i -g @aiken-lang/aikup && aikup install v1.1.24`), Yaci DevKit 0.12 for the devnet test (`npm i -g @bloxbean/yaci-devkit@0.12`). `npx cardano-init doctor` checks them.

```bash
cat .env.example                   # every variable and where it lives
just build                         # on-chain → blueprint, off-chain, frontend
just test                          # all tests, incl. the Yaci devnet end-to-end test
just frontend                      # web app on http://localhost:5173 (preprod)
just clean
```

To use the web app, put `VITE_BLOCKFROST_URL` (your Demeter URL) and the Pinata `VITE_IPFS_PIN_*` values in `.env.local` at the repo root (see `.env.example`), install a CIP-30 wallet (Eternl, Lace, …), switch it to **preprod**, and fund it from the [testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

To submit transactions from the CLI, copy `off-chain/.env.example` to `off-chain/.env.local` and fill in `DEMETER_API_KEY` and a throwaway test `MNEMONIC`. With a local devnet running (`just -f devnet/Justfile dev`) no API key is needed.

## Security notes

We reviewed every validator (`protocol_settings`, `canvas`, `claim_request`) against the cardano-dev-skills `review-contract` checklist. It found nothing critical or high. The attack suite, `off-chain/src/attacks.integration.test.ts`, takes one Canvas through its whole lifecycle on a local devnet. At each stage it tries the cheats from tickets 03–07 and checks that the validators refuse every one (24 tests).

What the checks cover:
- **Double satisfaction.** A Claim consumes exactly one Claim request. Each fee output carries its Canvas id as a tag. The exact per-Canvas mint stops two Claims or two Redeems from sharing a transaction.
- **Datum and value integrity.** Every continuing state output has its address, value and unchanged fields checked exactly. The state token only leaves the script when it is burned.
- **Minting.** Every mint redeemer checks the complete mint under its policy, so there is no free minting.
- **Lifecycle.** Each spend redeemer checks Open against Sold. A Sold Vault cannot be Claimed, re-priced or Cancelled. These cases are also in the attack suite.

Known limits, accepted for this MVP:
- **Settings trust (medium).** Claims and Buys read the live Protocol settings UTxO. If the settings admin retires it, Open Canvases can no longer be Claimed or Bought, though Cancel and Redeem still work. After the apply delay the admin can also raise the fee, up to 100%, for later Sales.
- **Rounding (low).** Redeem payouts round down. Redeeming in small pieces can only pay less, and the last redeemer collects the leftover dust.
- **Contention (low).** Each Canvas has a single state UTxO, so Claims and Redemptions on one Canvas happen one at a time.
- **Locked funds (info).** Anything sent to the `canvas` or `claim_request` address without a valid datum is locked forever. A claimant whose address is a script cannot withdraw a request. The fee address must be a key address, because fee outputs carry a datum tag.
- `giftcard.ak` is the scaffold's example validator and is never deployed.

## Roadmap

These come from testing the live site. They are out of scope for the hackathon because each one changes the contracts or is a product of its own:

- **The NFT shows the latest approved image.** Today the Canvas NFT's image is set once, when the Canvas opens (CIP-25 metadata), so a Buyer receives the seed image. Moving the NFT to CIP-68, which keeps an updatable reference datum, would let each approved Claim update the image the Buyer gets. That needs contract changes, a new review and a redeploy.
- **Composite images.** We still need to decide how contributions combine: a layered composite, a grid, or each approved remix replacing the last.
- **A remix editor.** Picking an image to remix would open an editor where you can add uploads or apply AI edits, through an API or your own connected accounts. The result is snapshotted and sent as your Claim request.
- **A gallery of sold Canvases** with their sale prices, including Canvases whose Vaults are fully redeemed (this needs a chain indexer).
- **Before mainnet:** an external audit, more stablecoins through Settings, and resale royalties for Share holders.

## Network

`CARDANO_NETWORK` in the committed root [`.env`](.env) picks the network for every component, including the frontend. It is `preprod`. See [`.env.example`](.env.example) for every variable.

## License

_TBD_
