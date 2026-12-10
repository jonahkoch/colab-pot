# coLab Pot

Co-own what you make together. A Creator opens a **Canvas** on Cardano with a seed image, an Asking price in a stablecoin, and a Contributor cap. Ownership is split into **Shares** on a halving schedule: the Creator claims half, and each approved Contributor claims half of what is left. Anyone can buy the Canvas at the Asking price; the payment goes into a **Vault**, and every Share holder redeems their Shares for their pro-rata cut. The contracts enforce every rule, so no trusted party tallies or pays out.

Built for the Cardano DevX Hackathon (10–13 Dec 2026).

> Status: scaffold. The protocol is not implemented yet; the generated gift-card example is still in place.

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
| Protocol settings | IOG ContractsLibrary Settings | _(ticket 02)_ |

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

| Item | Address / hash |
|------|----------------|
| Settings instance | _TBD_ |
| Canvas validator | _TBD_ |
| Share minting policy | _TBD_ |
| Vault validator | _TBD_ |
| Web app | _TBD_ |

## Run it

Prerequisites: Node 22, [just](https://just.systems), Aiken 1.1.24 (`npm i -g @aiken-lang/aikup && aikup install v1.1.24`), Yaci DevKit 0.12 for the devnet test (`npm i -g @bloxbean/yaci-devkit@0.12`). `npx cardano-init doctor` checks them.

```bash
cat .env.example                   # every variable and where it lives
just build                         # on-chain → blueprint, off-chain, frontend
just test                          # all tests, incl. the Yaci devnet end-to-end test
just frontend                      # web app on http://localhost:5173 (preprod)
just clean
```

To use the web app, install a CIP-30 wallet (Eternl, Lace, …), switch it to **preprod**, and fund it from the [testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet).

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

## Network

`CARDANO_NETWORK` in the committed root [`.env`](.env) picks the network for every component, including the frontend. It is `preprod`. See [`.env.example`](.env.example) for every variable.

## License

_TBD_
