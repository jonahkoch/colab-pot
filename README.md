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

## Network

`CARDANO_NETWORK` in the committed root [`.env`](.env) picks the network for every component, including the frontend. It is `preprod`. See [`.env.example`](.env.example) for every variable.

## License

_TBD_
