// Preprod deployment and demo for ticket 09 (Node only; reads off-chain/.env.local).
//
//   npx tsx src/preprod.ts status   wallets and balances
//   npx tsx src/preprod.ts fund     spread tADA from account 0 to the demo accounts
//   npx tsx src/preprod.ts deploy   launch the Protocol settings instance
//   npx tsx src/preprod.ts demo     open a Canvas, 2 Claims, a Buy, redeem every Share
//
// One throwaway test mnemonic drives several accounts of the same wallet:
// 0 = Creator and settings admin, 1 and 2 = Contributors, 3 = Buyer,
// 4 = fee address (receives only). Public results (policy ids, addresses,
// transaction hashes) are written to ../deployments/preprod.json.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { MeshWallet, TxBuilder, type UTxO, deserializeAddress, output } from "@meshsdk/core";

import {
  type Canvas,
  buyParts,
  canvasAddress,
  canvasId,
  canvasPolicyId,
  canvasScript,
  getCanvas,
  newCanvasDatum,
  openCanvasParts,
  redeemParts,
  shareUtxosOf,
} from "./canvas.js";
import { claimParts, claimRequestAddress, claimRequestHash, listClaimRequests, requestClaimParts } from "./claims.js";
import { createProvider, loadEnv } from "./node.js";
import {
  ADA,
  defaultProtocolSettings,
  findSettingsUtxo,
  launchProtocolSettingsParts,
  protocolSettingsAddress,
  protocolSettingsScript,
  readSettingsUtxo,
  settingsNftUnit,
} from "./settings.js";

const OUT = new URL("../../deployments/preprod.json", import.meta.url);
const APPLY_DELAY_MS = 3_600_000; // a change to the settings waits an hour
// Public test images pinned on IPFS (any CID works; these are the devnet tests' CIDs).
const SEED_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const REMIX_A = "bafkreidivzimqfqtoqxkrpge6bjyhlvxqs3rhe73owtmdulaxr5do5in7u";
const REMIX_B = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const PRICE = 300_000_000n;

type Deployment = {
  network: "preprod";
  settings?: {
    seed: { txHash: string; outputIndex: number };
    adminKeyHash: string;
    applyDelayMs: number;
    policyId: string;
    address: string;
    launchTx: string;
  };
  canvas?: { policyId: string; address: string; claimRequestHash: string; claimRequestAddress: string };
  demo?: Record<string, string | string[]>;
};

const read = (): Deployment =>
  existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { network: "preprod" };
const write = (d: Deployment) => writeFileSync(OUT, JSON.stringify(d, null, 2) + "\n");

const loaded = loadEnv();
if (!loaded.ok) {
  console.error("Missing in off-chain/.env.local:", loaded.missing.join(", "));
  process.exit(1);
}
const env = loaded.env;
if (env.network !== "preprod") throw new Error(`CARDANO_NETWORK is ${env.network}; this script is for preprod`);
const provider = createProvider(env.provider);
const builder = new TxBuilder({ network: "preprod", provider: provider as never });

type Account = { wallet: MeshWallet; address: string; keyHash: string };
async function account(index: number): Promise<Account> {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    accountIndex: index,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function confirmed(hash: string) {
  for (let i = 0; i < 180; i++) {
    try {
      const u = await provider.fetchUTxOs(hash);
      if (u.length > 0) return u;
    } catch {
      /* not seen yet */
    }
    await wait(5000);
  }
  throw new Error(`tx ${hash} not confirmed after 15 minutes`);
}
async function submit(who: Account, parts: Parameters<TxBuilder["build"]>[0], what: string) {
  const built = await builder.build(parts, { payer: who.wallet });
  const hash = await who.wallet.submitTx(await who.wallet.signTx(built.tx, true));
  console.log(`  ${what}: ${hash} (waiting for confirmation…)`);
  await confirmed(hash);
  await wait(20_000); // let the indexer catch up on addresses too
  return hash;
}
const lovelace = async (a: Account) =>
  (await provider.fetchAddressUTxOs(a.address))
    .flatMap((u) => u.output.amount)
    .filter((x) => x.unit === "lovelace")
    .reduce((s, x) => s + BigInt(x.quantity), 0n);

const cmd = process.argv[2] ?? "status";
const accounts = await Promise.all([0, 1, 2, 3, 4].map(account));
const [creator, contribA, contribB, buyer, fees] = accounts;

if (cmd === "status") {
  const names = ["creator/admin", "contributor A", "contributor B", "buyer", "fee address"];
  for (const [i, a] of accounts.entries())
    console.log(`${i} ${names[i].padEnd(14)} ${a.address}  ${Number(await lovelace(a)) / 1e6} tADA`);
} else if (cmd === "fund") {
  const want: [Account, bigint][] = [
    [contribA, 20_000_000n],
    [contribB, 20_000_000n],
    [buyer, PRICE + 30_000_000n],
  ];
  const parts = [];
  for (const [a, amount] of want) if ((await lovelace(a)) < amount) parts.push(output({ address: a.address, value: { lovelace: amount } }));
  if (parts.length === 0) console.log("Demo accounts already funded.");
  else await submit(creator, parts, "fund demo accounts");
} else if (cmd === "deploy") {
  const d = read();
  if (d.settings) {
    console.log("Already deployed:", d.settings.policyId);
  } else {
    const [seed] = await creator.wallet.getUtxos();
    if (!seed) throw new Error("account 0 has no UTxOs: fund it from the faucet first");
    const params = {
      seedUtxo: seed.input,
      proposeAuth: { kind: "key" as const, hash: creator.keyHash },
      applyAuth: { kind: "key" as const, hash: creator.keyHash },
      applyDelay: APPLY_DELAY_MS,
    };
    const script = protocolSettingsScript(params);
    const settings = defaultProtocolSettings({ network: "preprod", feeAddress: fees.address });
    const launchTx = await submit(
      creator,
      launchProtocolSettingsParts({ script, seedUtxo: seed, settings, applyAuth: params.applyAuth, networkId: 0 }),
      "launch Protocol settings",
    );
    const policyId = settingsNftUnit(script).slice(0, 56);
    const cScript = canvasScript(policyId);
    d.settings = {
      seed: { txHash: seed.input.txHash, outputIndex: seed.input.outputIndex },
      adminKeyHash: creator.keyHash,
      applyDelayMs: APPLY_DELAY_MS,
      policyId,
      address: protocolSettingsAddress(script, 0),
      launchTx,
    };
    d.canvas = {
      policyId: canvasPolicyId(cScript),
      address: canvasAddress(cScript, 0),
      claimRequestHash: claimRequestHash(),
      claimRequestAddress: claimRequestAddress(0),
    };
    write(d);
    console.log("Deployed. Settings policy id:", policyId);
  }
} else if (cmd === "demo") {
  const d = read();
  if (!d.settings) throw new Error("Run deploy first");
  const sScript = protocolSettingsScript({
    seedUtxo: d.settings.seed,
    proposeAuth: { kind: "key", hash: d.settings.adminKeyHash },
    applyAuth: { kind: "key", hash: d.settings.adminKeyHash },
    applyDelay: d.settings.applyDelayMs,
  });
  const settingsUtxo: UTxO = await findSettingsUtxo(provider, sScript, 0);
  const protocol = readSettingsUtxo(settingsUtxo, 0).current;
  const script = canvasScript(d.settings.policyId);
  const demo: Record<string, string | string[]> = {};
  const reread = (c: Canvas) => getCanvas(provider, script, 0, c.id);

  console.log("Open a Canvas (cap 4: the Creator gets 8 of 16 Shares)");
  const seed = (await provider.fetchAddressUTxOs(creator.address)).find((u) => u.input.outputIndex < 256);
  if (!seed) throw new Error("no seed UTxO");
  const datum = newCanvasDatum({ seedImage: SEED_CID, paymentAsset: ADA, askingPrice: PRICE, cap: 4 }, creator.keyHash);
  demo.open = await submit(
    creator,
    openCanvasParts({ script, settingsUtxo, seedUtxo: seed, creator: creator.keyHash, creatorAddress: creator.address, datum, networkId: 0 }),
    "open",
  );
  let canvas = await getCanvas(provider, script, 0, canvasId(seed.input));
  demo.canvasId = canvas.id;

  demo.claims = [];
  for (const [who, cid, parent, name] of [
    [contribA, REMIX_A, SEED_CID, "A"],
    [contribB, REMIX_B, REMIX_A, "B"],
  ] as const) {
    console.log(`Contributor ${name} requests a Claim; the Creator approves`);
    const reqHash = await submit(
      who,
      requestClaimParts({ canvas, settings: protocol, contribution: cid, parent, claimant: who.address, networkId: 0 }),
      `request ${name}`,
    );
    const request = (await listClaimRequests(provider, 0, canvas)).find((r) => r.utxo.input.txHash === reqHash);
    if (!request) throw new Error("request not found");
    demo.claims.push(reqHash, await submit(creator, claimParts({ script, settingsUtxo, canvas, request }), `approve ${name}`));
    canvas = await reread(canvas);
  }

  console.log("The Buyer pays the Asking price: NFT to the Buyer, 99% to the Vault, 1% fee");
  demo.buy = await submit(buyer, buyParts({ script, canvas, settingsUtxo, protocol, buyerAddress: buyer.address }), "buy");
  canvas = await reread(canvas);

  demo.redeems = [];
  for (const [who, name] of [
    [contribA, "A"],
    [contribB, "B"],
    [creator, "Creator (last: empties the Vault)"],
  ] as const) {
    const shareUtxos = shareUtxosOf(await provider.fetchAddressUTxOs(who.address), canvas);
    const shares = shareUtxos.flatMap((u) => u.output.amount).filter((a) => a.unit === canvas.shareUnit).reduce((s, a) => s + BigInt(a.quantity), 0n);
    console.log(`${name} redeems ${shares} Shares`);
    demo.redeems.push(await submit(who, redeemParts({ script, canvas, shareUtxos, shares }), `redeem ${name}`));
    if (who !== creator) canvas = await reread(canvas);
  }
  d.demo = demo;
  write(d);
  console.log("Demo complete:", JSON.stringify(demo, null, 2));
} else {
  console.error(`Unknown command ${cmd}`);
  process.exit(1);
}
