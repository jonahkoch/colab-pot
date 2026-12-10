import { existsSync } from "node:fs";

import {
  MeshWallet,
  TxBuilder,
  type UTxO,
  YaciProvider,
  deserializeAddress,
  spend,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type OpenCanvasDatum,
  canvasAddress,
  canvasId,
  canvasPolicyId,
  canvasScript,
  getCanvas,
  listCanvases,
  newCanvasDatum,
  nftName,
  openCanvasParts,
  shareAllotment,
  shareName,
  stateName,
  totalShares,
} from "./canvas.js";
import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork } from "./node.js";
import {
  ADA,
  USDCX_PREPROD,
  defaultProtocolSettings,
  findSettingsUtxo,
  launchProtocolSettingsParts,
  protocolSettingsScript,
  settingsNftUnit,
} from "./settings.js";

// Devnet end-to-end test for ticket 03: open a Canvas against a real
// Protocol settings instance, and see the validator refuse a disallowed
// Payment asset, a cap above the maximum, and a second Open of the same Canvas.
// Runs when a devnet is up (INDEXER_URL) and the blueprint is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const NETWORK_ID = 0 as const;
const CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Account = { wallet: MeshWallet; address: string; keyHash: string };

(canRun ? describe : describe.skip)("Open a Canvas on a Yaci devnet", () => {
  let provider: YaciProvider;
  let builder: TxBuilder;
  let creator: Account;
  let script: ReturnType<typeof canvasScript>;
  let settingsUtxo: UTxO;

  async function confirmed(txHash: string): Promise<UTxO[]> {
    for (let i = 0; i < 90; i++) {
      try {
        const utxos = await provider.fetchUTxOs(txHash);
        if (utxos.length > 0) return utxos;
      } catch {
        // not indexed yet
      }
      await wait(1000);
    }
    throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
  }

  /** The faucet answers 500 "Topup failed" when top-ups collide; retry. */
  async function topup(address: string, ada: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return void (await provider.addressTopup(address, ada));
      } catch (err) {
        if (attempt >= 5) throw err;
        await wait(1500 * attempt);
      }
    }
  }

  async function fundedAccount(): Promise<Account> {
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const wallet = new MeshWallet({
      networkId: NETWORK_ID,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words },
    });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    for (const ada of ["10", "1000", "1000"]) await topup(address, ada);
    for (let i = 0; i < 60; i++) {
      if ((await provider.fetchAddressUTxOs(address)).length >= 3) break;
      await wait(1000);
    }
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  }

  async function submit(payer: Account, parts: Parameters<TxBuilder["build"]>[0]) {
    const built = await builder.build(parts, { payer: payer.wallet });
    const signed = await payer.wallet.signTx(built.tx, true);
    const hash = await payer.wallet.submitTx(signed);
    const outputs = await confirmed(hash);
    return { built, hash, outputs };
  }

  /** A wallet UTxO to seed a Canvas, not `except`. */
  async function seedUtxo(except: UTxO[] = []): Promise<UTxO> {
    const taken = new Set(except.map((u) => `${u.input.txHash}#${u.input.outputIndex}`));
    const utxos = await provider.fetchAddressUTxOs(creator.address);
    const seed = utxos.find(
      (u) => u.input.outputIndex < 256 && !taken.has(`${u.input.txHash}#${u.input.outputIndex}`),
    );
    if (!seed) throw new Error("no seed UTxO left");
    return seed;
  }

  function openParts(seed: UTxO, datum: OpenCanvasDatum) {
    return openCanvasParts({
      script,
      settingsUtxo,
      seedUtxo: seed,
      creator: creator.keyHash,
      creatorAddress: creator.address,
      datum,
      networkId: NETWORK_ID,
    });
  }

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    creator = await fundedAccount();
    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: NETWORK_ID,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: [],
      },
      provider,
    );
    builder = new TxBuilder({ network, provider });

    // A Protocol settings instance: tADA only, max cap 30.
    const [seed] = await creator.wallet.getUtxos();
    const settings = protocolSettingsScript({
      seedUtxo: seed.input,
      proposeAuth: { kind: "key", hash: creator.keyHash },
      applyAuth: { kind: "key", hash: creator.keyHash },
      applyDelay: 4_000,
    });
    await submit(
      creator,
      launchProtocolSettingsParts({
        script: settings,
        seedUtxo: seed,
        settings: defaultProtocolSettings({ network: "devnet", feeAddress: creator.address }),
        applyAuth: { kind: "key", hash: creator.keyHash },
        networkId: NETWORK_ID,
      }),
    );
    settingsUtxo = await findSettingsUtxo(provider, settings, NETWORK_ID);
    script = canvasScript(settingsNftUnit(settings).slice(0, 56));
  }, 180_000);

  let opened: { seed: UTxO; id: string };

  it("opens a Canvas: NFT and state token locked, the Creator gets 2^(cap-1) Shares", async () => {
    const cap = 4;
    const seed = await seedUtxo();
    const datum = newCanvasDatum(
      { seedImage: CID, paymentAsset: ADA, askingPrice: 100_000_000n, cap },
      creator.keyHash,
    );
    const { outputs } = await submit(creator, openParts(seed, datum));
    const id = canvasId(seed.input);
    const policy = canvasPolicyId(script);
    opened = { seed, id };

    // The state UTxO at the script holds exactly the Canvas NFT and state token.
    const state = outputs.find((o) => o.output.address === canvasAddress(script, NETWORK_ID))!;
    const tokens = state.output.amount
      .filter((a) => a.unit !== "lovelace")
      .map(({ unit, quantity }) => ({ unit, quantity }));
    expect(tokens).toEqual(
      expect.arrayContaining([
        { unit: policy + nftName(id), quantity: "1" },
        { unit: policy + stateName(id), quantity: "1" },
      ]),
    );
    expect(tokens).toHaveLength(2);

    // The Creator holds exactly 2^(cap-1) Shares: half of the 2^cap total.
    const shareUnit = policy + shareName(id);
    const held = (await provider.fetchAddressUTxOs(creator.address))
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === shareUnit)
      .reduce((s, a) => s + BigInt(a.quantity), 0n);
    expect(held).toBe(8n);
    expect(held * 2n).toBe(totalShares(cap));

    // The Canvas list and getCanvas read it back.
    const canvas = await getCanvas(provider, script, NETWORK_ID, id);
    expect(canvas.datum).toEqual(datum);
    expect(canvas.holdsNft).toBe(true);
    expect((await listCanvases(provider, script, NETWORK_ID)).map((c) => c.id)).toContain(id);
  }, 180_000);

  it("opens a Canvas with the cap left open (30): 2^29 Shares to the Creator", async () => {
    const seed = await seedUtxo([opened.seed]);
    const datum = newCanvasDatum(
      { seedImage: CID, paymentAsset: ADA, askingPrice: 5_000_000n, cap: null },
      creator.keyHash,
    );
    await submit(creator, openParts(seed, datum));
    const canvas = await getCanvas(provider, script, NETWORK_ID, canvasId(seed.input));
    expect(canvas.datum).toMatchObject({ cap: 30, sharesMinted: shareAllotment(30, 0) });
  }, 180_000);

  it("refuses a Payment asset the Protocol settings don't allow", async () => {
    const seed = await seedUtxo([opened.seed]);
    const datum = newCanvasDatum(
      { seedImage: CID, paymentAsset: USDCX_PREPROD, askingPrice: 1_000_000n, cap: 4 },
      creator.keyHash,
    );
    await expect(builder.build(openParts(seed, datum), { payer: creator.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses a cap above the maximum", async () => {
    const seed = await seedUtxo([opened.seed]);
    const datum: OpenCanvasDatum = {
      ...newCanvasDatum({ seedImage: CID, paymentAsset: ADA, askingPrice: 1_000_000n, cap: 30 }, creator.keyHash),
      cap: 31,
      sharesMinted: 1n << 30n,
    };
    await expect(builder.build(openParts(seed, datum), { payer: creator.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses to open the same Canvas twice", async () => {
    // Name every token after the first Canvas's (already spent) seed, but
    // spend a fresh UTxO: the policy requires the seed itself.
    const fresh = await seedUtxo([opened.seed]);
    const datum = newCanvasDatum(
      { seedImage: CID, paymentAsset: ADA, askingPrice: 100_000_000n, cap: 4 },
      creator.keyHash,
    );
    const parts = openParts(opened.seed, datum);
    parts[2] = spend.pubKey({ utxo: fresh });
    await expect(builder.build(parts, { payer: creator.wallet })).rejects.toThrow();
    // Only one Canvas carries that id.
    const same = (await listCanvases(provider, script, NETWORK_ID)).filter((c) => c.id === opened.id);
    expect(same).toHaveLength(1);
  }, 120_000);
});
