import { existsSync } from "node:fs";

import {
  MeshWallet,
  TxBuilder,
  type UTxO,
  YaciProvider,
  deserializeAddress,
  output,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type Canvas,
  type OpenCanvasDatum,
  buyErrors,
  buyParts,
  canvasDatumToData,
  canvasId,
  canvasScript,
  getCanvas,
  newCanvasDatum,
  openCanvasParts,
  saleSplit,
} from "./canvas.js";
import { claimParts, listClaimRequests, requestClaimParts } from "./claims.js";
import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork } from "./node.js";
import {
  ADA,
  type ProtocolSettings,
  defaultProtocolSettings,
  findSettingsUtxo,
  launchProtocolSettingsParts,
  protocolSettingsScript,
  settingsNftUnit,
} from "./settings.js";

// Devnet end-to-end test for ticket 06: a Buyer buys an Open Canvas after a
// Claim (the Vault gets the Asking price minus the 1% fee, the fee address the
// fee, the Buyer the Canvas NFT, the datum becomes Sold), the validator refuses
// paying less, skipping the fee, keeping the NFT in the Vault and buying a Sold
// Canvas, and the Creator buys out a Canvas through the same action.
// "Wrong Payment asset" needs a second asset on the devnet; the Aiken tests
// cover it. Runs when a devnet is up (INDEXER_URL) and the blueprint is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const NETWORK_ID = 0 as const;
const CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const REMIX = "bafkreidivzimqfqtoqxkrpge6bjyhlvxqs3rhe73owtmdulaxr5do5in7u";
const PRICE = 300_000_000n;
const DEPOSIT = 2_000_000n;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Account = { wallet: MeshWallet; address: string; keyHash: string };
type Parts = ReturnType<typeof buyParts>;

(canRun ? describe : describe.skip)("Buy and Buyout on a Yaci devnet", () => {
  let provider: YaciProvider;
  let builder: TxBuilder;
  let creator: Account;
  let contributor: Account;
  let buyer: Account;
  let treasury: Account;
  let protocol: ProtocolSettings;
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
    contributor = await fundedAccount();
    buyer = await fundedAccount();
    treasury = await fundedAccount();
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

    // A Protocol settings instance: tADA only, max cap 30, 1% fee to the treasury.
    const [seed] = await creator.wallet.getUtxos();
    const settings = protocolSettingsScript({
      seedUtxo: seed.input,
      proposeAuth: { kind: "key", hash: creator.keyHash },
      applyAuth: { kind: "key", hash: creator.keyHash },
      applyDelay: 4_000,
    });
    protocol = defaultProtocolSettings({ network: "devnet", feeAddress: treasury.address });
    await submit(
      creator,
      launchProtocolSettingsParts({
        script: settings,
        seedUtxo: seed,
        settings: protocol,
        applyAuth: { kind: "key", hash: creator.keyHash },
        networkId: NETWORK_ID,
      }),
    );
    settingsUtxo = await findSettingsUtxo(provider, settings, NETWORK_ID);
    script = canvasScript(settingsNftUnit(settings).slice(0, 56));
  }, 240_000);

  /** Open a fresh Canvas with cap 4 (8 Shares to the Creator). */
  async function openCanvas(askingPrice = PRICE): Promise<Canvas> {
    const utxos = await provider.fetchAddressUTxOs(creator.address);
    const seed = utxos.find((u) => u.input.outputIndex < 256);
    if (!seed) throw new Error("no seed UTxO left");
    const datum: OpenCanvasDatum = newCanvasDatum(
      { seedImage: CID, paymentAsset: ADA, askingPrice, cap: 4 },
      creator.keyHash,
    );
    await submit(
      creator,
      openCanvasParts({
        script,
        settingsUtxo,
        seedUtxo: seed,
        creator: creator.keyHash,
        creatorAddress: creator.address,
        datum,
        networkId: NETWORK_ID,
      }),
    );
    return getCanvas(provider, script, NETWORK_ID, canvasId(seed.input));
  }

  const reread = (c: Canvas) => getCanvas(provider, script, NETWORK_ID, c.id);

  const holds = async (who: Account, unit: string) =>
    (await provider.fetchAddressUTxOs(who.address))
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === unit)
      .reduce((s, a) => s + BigInt(a.quantity), 0n);

  /** The fee outputs at the treasury tagged with this Canvas's id. */
  const feeOutputs = async (c: Canvas) =>
    (await provider.fetchAddressUTxOs(treasury.address)).filter((u) => u.output.plutusData === `581c${c.id}`);

  const buy = (c: Canvas, who: Account) =>
    buyParts({ script, canvas: c, settingsUtxo, protocol, buyerAddress: who.address });

  /** Replace the Vault output part, keeping its label. */
  function withVault(parts: Parts, value: Record<string, bigint>, data = undefined as unknown): Parts {
    const at = parts.findIndex((p) => p.kind === "output" && p.label === "canvas-vault");
    const copy = [...parts];
    const vault = parts[at] as { output: { address: string } };
    copy[at] = output({
      label: "canvas-vault",
      address: vault.output.address,
      value,
      datum: { type: "inline", data: data as never },
    }) as never;
    return copy;
  }

  let canvas: Canvas;

  it("takes a Claim from a Contributor before the Sale", async () => {
    canvas = await openCanvas();
    const { hash } = await submit(
      contributor,
      requestClaimParts({
        canvas,
        settings: { claimRequestDeposit: DEPOSIT },
        contribution: REMIX,
        parent: CID,
        claimant: contributor.address,
        networkId: NETWORK_ID,
      }),
    );
    const request = (await listClaimRequests(provider, NETWORK_ID, canvas)).find((r) => r.utxo.input.txHash === hash);
    if (!request) throw new Error("the Claim request was not found");
    await submit(creator, claimParts({ script, settingsUtxo, canvas, request }));
    canvas = await reread(canvas);
    expect(canvas.datum).toMatchObject({ state: "open", claimsMade: 2, sharesMinted: 12n });
  }, 240_000);

  it("refuses paying less than the Asking price", async () => {
    const cheap = { ...canvas, datum: { ...(canvas.datum as OpenCanvasDatum), askingPrice: PRICE - 1_000_000n } };
    await expect(builder.build(buy(cheap, buyer), { payer: buyer.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses a Buy that skips the fee", async () => {
    const parts = buy(canvas, buyer).filter(
      (p) => !(p.kind === "output" && (p as { output: { address: string } }).output.address !== buyer.address && p.label !== "canvas-vault"),
    );
    await expect(builder.build(parts, { payer: buyer.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses a Buy that leaves the Canvas NFT in the Vault", async () => {
    const { vault } = saleSplit(PRICE, protocol.feeBps);
    const lovelace = 3_000_000n + vault;
    const parts = withVault(
      buy(canvas, buyer).slice(0, -1), // drop the NFT to the Buyer
      { lovelace, [canvas.stateUnit]: 1n, [canvas.nftUnit]: 1n },
      canvasDatumToData({ state: "sold", paymentAsset: ADA, fundsLeft: vault, sharesLeft: 12n }),
    );
    await expect(builder.build(parts, { payer: buyer.wallet })).rejects.toThrow();
  }, 120_000);

  it("a Buyer buys: Canvas NFT to the Buyer, price minus fee in the Vault, fee to the fee address", async () => {
    expect(buyErrors(canvas)).toEqual([]);
    const { fee, vault } = saleSplit(PRICE, protocol.feeBps);
    expect(fee).toBe(3_000_000n);
    await submit(buyer, buy(canvas, buyer));

    const sold = await reread(canvas);
    expect(sold.datum).toEqual({ state: "sold", paymentAsset: ADA, fundsLeft: vault, sharesLeft: 12n });
    expect(sold.holdsNft).toBe(false);
    expect(sold.stateUtxo.output.amount).toEqual(
      expect.arrayContaining([
        { unit: "lovelace", quantity: String(3_000_000n + vault) },
        { unit: canvas.stateUnit, quantity: "1" },
      ]),
    );
    expect(sold.stateUtxo.output.amount).toHaveLength(2);
    expect(await holds(buyer, canvas.nftUnit)).toBe(1n);
    const fees = await feeOutputs(canvas);
    expect(fees).toHaveLength(1);
    expect(fees[0].output.amount.find((a) => a.unit === "lovelace")?.quantity).toBe(String(fee));
    expect(buyErrors(sold)).toEqual(["This Canvas is already sold"]);
    canvas = sold;
  }, 240_000);

  it("refuses buying a Sold Canvas", async () => {
    // Pretend the Vault is still Open: the validator reads the real Sold datum.
    const { datum: _sold, ...rest } = canvas;
    const pretend: Canvas = {
      ...rest,
      holdsNft: true,
      datum: newCanvasDatum({ seedImage: CID, paymentAsset: ADA, askingPrice: PRICE, cap: 4 }, creator.keyHash),
    };
    const parts = buy(pretend, buyer).slice(0, -1); // there is no NFT to hand over
    await expect(builder.build(parts, { payer: buyer.wallet })).rejects.toThrow();
  }, 120_000);

  it("the Creator buys out their own Canvas through the same action", async () => {
    const own = await openCanvas(50_000_000n);
    // A holder outside the Creator's wallet: the Vault pays them later.
    await submit(creator, [output({ address: contributor.address, value: { [own.shareUnit]: 2n } })]);
    const { fee, vault } = saleSplit(50_000_000n, protocol.feeBps);
    await submit(creator, buy(own, creator));
    const out = await reread(own);
    expect(out.datum).toEqual({ state: "sold", paymentAsset: ADA, fundsLeft: vault, sharesLeft: 8n });
    expect(await holds(creator, own.nftUnit)).toBe(1n);
    // A 0.5 tADA fee is rounded up to the 2 tADA a fee output needs.
    expect(fee).toBe(500_000n);
    const fees = await feeOutputs(own);
    expect(fees).toHaveLength(1);
    expect(BigInt(fees[0].output.amount.find((a) => a.unit === "lovelace")?.quantity ?? 0)).toBeGreaterThanOrEqual(fee);
  }, 300_000);
});
