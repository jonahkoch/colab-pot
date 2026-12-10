import { existsSync } from "node:fs";

import {
  MeshWallet,
  TxBuilder,
  type UTxO,
  YaciProvider,
  deserializeAddress,
  mint,
  output,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type Canvas,
  type OpenCanvasDatum,
  cancelErrors,
  cancelParts,
  canvasId,
  canvasScript,
  getCanvas,
  listCanvases,
  newCanvasDatum,
  nftName,
  openCanvasParts,
  raisePriceErrors,
  raisePriceParts,
  shareName,
  sharesIn,
  stateName,
} from "./canvas.js";
import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork } from "./node.js";
import {
  ADA,
  defaultProtocolSettings,
  findSettingsUtxo,
  launchProtocolSettingsParts,
  protocolSettingsScript,
  settingsNftUnit,
} from "./settings.js";

// Devnet end-to-end test for ticket 05: the Creator raises the Asking price
// (the validator refuses a lower price and a missing signature) and cancels a
// Canvas once every Share is back (refused while one is out, or unsigned).
// "Neither after a Sale" needs Buy (ticket 06); the Aiken tests cover it.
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

(canRun ? describe : describe.skip)("Raise price and Cancel on a Yaci devnet", () => {
  let provider: YaciProvider;
  let builder: TxBuilder;
  let creator: Account;
  let stranger: Account;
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
    stranger = await fundedAccount();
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


  /** Open a fresh Canvas with cap 4 (8 Shares to the Creator). */
  async function openCanvas(askingPrice = 100_000_000n): Promise<Canvas> {
    const seed = await seedUtxo();
    const datum = newCanvasDatum({ seedImage: CID, paymentAsset: ADA, askingPrice, cap: 4 }, creator.keyHash);
    await submit(creator, openParts(seed, datum));
    return getCanvas(provider, script, NETWORK_ID, canvasId(seed.input));
  }

  const reread = (c: Canvas) => getCanvas(provider, script, NETWORK_ID, c.id);

  async function shareUtxos(owner: Account, c: Canvas): Promise<UTxO[]> {
    return (await provider.fetchAddressUTxOs(owner.address)).filter((u) =>
      u.output.amount.some((a) => a.unit === c.shareUnit),
    );
  }

  /** Send `n` Shares from one account to another. */
  async function sendShares(from: Account, to: Account, c: Canvas, n: bigint) {
    await submit(from, [output({ address: to.address, value: { [c.shareUnit]: n } })]);
  }

  /** The parts minus the Creator's signature guard (the first part). */
  const unsigned = <T,>(parts: T[]) => parts.slice(1);

  let canvas: Canvas;

  it("raises the Asking price, and keeps everything else", async () => {
    canvas = await openCanvas();
    expect(raisePriceErrors(canvas, 150_000_000n)).toEqual([]);
    await submit(creator, raisePriceParts({ script, canvas, newPrice: 150_000_000n }));
    const raised = await reread(canvas);
    expect(raised.datum).toEqual({ ...canvas.datum, askingPrice: 150_000_000n });
    expect(raised.holdsNft).toBe(true);
    expect(raised.stateUtxo.output.amount).toEqual(expect.arrayContaining(canvas.stateUtxo.output.amount));
    canvas = raised;
  }, 180_000);

  it("allows raising to the same price", async () => {
    await submit(creator, raisePriceParts({ script, canvas, newPrice: 150_000_000n }));
    canvas = await reread(canvas);
    expect(canvas.datum).toMatchObject({ askingPrice: 150_000_000n });
  }, 180_000);

  it("refuses to lower the Asking price", async () => {
    expect(raisePriceErrors(canvas, 149_999_999n)).toEqual(["The Asking price can only go up"]);
    await expect(
      builder.build(raisePriceParts({ script, canvas, newPrice: 149_999_999n }), { payer: creator.wallet }),
    ).rejects.toThrow();
  }, 120_000);

  it("refuses a raise the Creator didn't sign", async () => {
    await expect(
      builder.build(unsigned(raisePriceParts({ script, canvas, newPrice: 200_000_000n })), {
        payer: stranger.wallet,
      }),
    ).rejects.toThrow();
  }, 120_000);

  it("refuses to cancel while a Share is still out", async () => {
    await sendShares(creator, stranger, canvas, 1n);
    const held = sharesIn(await shareUtxos(creator, canvas), canvas.shareUnit);
    expect(held).toBe(7n);
    expect(cancelErrors(canvas, held)).toHaveLength(1);

    // Burning only the 7 Shares the Creator holds: the policy wants all 8.
    const parts = cancelParts({ script, canvas, shareUtxos: await shareUtxos(creator, canvas) });
    const mintAt = parts.findIndex((p) => p.kind === "mint");
    parts[mintAt] = mint.plutus({
      script,
      redeemer: { data: { alternative: 1, fields: [canvas.id] } },
      assets: { [nftName(canvas.id)]: -1n, [stateName(canvas.id)]: -1n, [shareName(canvas.id)]: -7n },
    });
    await expect(builder.build(parts, { payer: creator.wallet })).rejects.toThrow();
    // Burning all 8 can't balance: the eighth isn't the Creator's.
    await expect(
      builder.build(cancelParts({ script, canvas, shareUtxos: await shareUtxos(creator, canvas) }), {
        payer: creator.wallet,
      }),
    ).rejects.toThrow();
  }, 240_000);

  it("refuses a Cancel the Creator didn't sign", async () => {
    // The stranger gathers all 8 Shares and tries to cancel without the Creator.
    await sendShares(creator, stranger, canvas, 7n);
    const parts = unsigned(cancelParts({ script, canvas, shareUtxos: await shareUtxos(stranger, canvas) }));
    await expect(builder.build(parts, { payer: stranger.wallet })).rejects.toThrow();
    // Give them all back to the Creator.
    await sendShares(stranger, creator, canvas, 8n);
  }, 240_000);

  it("cancels once every Share is back: NFT, state token and Shares burned", async () => {
    const back = await shareUtxos(creator, canvas);
    expect(sharesIn(back, canvas.shareUnit)).toBe(8n);
    expect(cancelErrors(canvas, 8n)).toEqual([]);
    await submit(creator, cancelParts({ script, canvas, shareUtxos: back }));

    expect((await listCanvases(provider, script, NETWORK_ID)).map((c) => c.id)).not.toContain(canvas.id);
    const left = [...(await provider.fetchAddressUTxOs(creator.address)), ...(await provider.fetchAddressUTxOs(stranger.address))]
      .flatMap((u) => u.output.amount)
      .filter((a) => [canvas.nftUnit, canvas.stateUnit, canvas.shareUnit].includes(a.unit));
    expect(left).toEqual([]);
  }, 240_000);
});
