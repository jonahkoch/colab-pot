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
  buyParts,
  canvasDatumToData,
  canvasId,
  canvasScript,
  getCanvas,
  getHoldings,
  listCanvases,
  newCanvasDatum,
  openCanvasParts,
  redeemErrors,
  redeemParts,
  redemptionPayout,
  saleSplit,
  shareUtxosOf,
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

// Devnet end-to-end test for ticket 07: after a Contributor's Claim and a
// Sale, the Contributor redeems part of their Shares and then the rest, and the
// Creator, last, empties the Vault (the state token is burned). Each step pays
// floor(funds_left × x ÷ shares_left) and together they pay out exactly the
// Vault. The validator refuses redeeming before a Sale, more Shares than are
// burned, and taking more than the payout. Runs when a devnet is up
// (INDEXER_URL) and the blueprint is bundled.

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
type Parts = ReturnType<typeof redeemParts>;

(canRun ? describe : describe.skip)("Redeem on a Yaci devnet", () => {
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

  const lovelaceOf = (u: UTxO) => BigInt(u.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");

  const redeem = async (c: Canvas, who: Account, shares: bigint) =>
    redeemParts({
      script,
      canvas: c,
      shareUtxos: shareUtxosOf(await provider.fetchAddressUTxOs(who.address), c),
      shares,
    });

  /** Replace the Vault output part, keeping its label. */
  function withVault(parts: Parts, value: Record<string, bigint>, data: unknown): Parts {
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
  let vaultTotal: bigint;
  let paid = 0n;

  it("opens a Canvas, takes a Contributor's Claim, and sells it", async () => {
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
    expect(canvas.datum).toMatchObject({ state: "open", sharesMinted: 12n });
    expect(redeemErrors(canvas, 8n, 1n)).toEqual(["Shares can only be redeemed after a Sale"]);

    await submit(buyer, buyParts({ script, canvas, settingsUtxo, protocol, buyerAddress: buyer.address }));
    canvas = await reread(canvas);
    vaultTotal = saleSplit(PRICE, protocol.feeBps).vault;
    expect(canvas.datum).toEqual({ state: "sold", paymentAsset: ADA, fundsLeft: vaultTotal, sharesLeft: 12n });
    const held = await getHoldings(provider, script, NETWORK_ID, contributor.address);
    expect(held.map((h) => [h.canvas.id, h.shares])).toEqual([[canvas.id, 4n]]);
  }, 300_000);

  it("refuses redeeming before a Sale", async () => {
    const open = await openCanvas();
    const pretend: Canvas = { ...open, datum: { state: "sold", paymentAsset: ADA, fundsLeft: 0n, sharesLeft: 8n } };
    const parts = await redeem(pretend, creator, 2n);
    await expect(builder.build(parts, { payer: creator.wallet })).rejects.toThrow();
  }, 180_000);

  it("refuses taking more than the payout", async () => {
    const parts = await redeem(canvas, contributor, 1n);
    const payout = redemptionPayout(vaultTotal, 12n, 1n);
    const bad = withVault(
      parts,
      { lovelace: lovelaceOf(canvas.stateUtxo) - payout - 1_000_000n, [canvas.stateUnit]: 1n },
      canvasDatumToData({ state: "sold", paymentAsset: ADA, fundsLeft: vaultTotal - payout, sharesLeft: 11n }),
    );
    await expect(builder.build(bad, { payer: contributor.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses recording fewer Shares burned than the Vault gives up", async () => {
    // Burn 1 Share but take the payout of 2.
    const parts = await redeem(canvas, contributor, 1n);
    const payout = redemptionPayout(vaultTotal, 12n, 2n);
    const bad = withVault(
      parts,
      { lovelace: lovelaceOf(canvas.stateUtxo) - payout, [canvas.stateUnit]: 1n },
      canvasDatumToData({ state: "sold", paymentAsset: ADA, fundsLeft: vaultTotal - payout, sharesLeft: 10n }),
    );
    await expect(builder.build(bad, { payer: contributor.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses over-redeeming: more Shares than the holder has", async () => {
    expect(redeemErrors(canvas, 4n, 5n)).toEqual(["You hold 4 Shares of this Canvas"]);
    const parts = await redeem(canvas, contributor, 5n);
    await expect(builder.build(parts, { payer: contributor.wallet })).rejects.toThrow();
  }, 120_000);

  /** Redeem and check the Vault lost exactly the payout. */
  async function redeemAndCheck(who: Account, shares: bigint) {
    const before = canvas;
    if (before.datum.state !== "sold") throw new Error("not sold");
    const payout = redemptionPayout(before.datum.fundsLeft, before.datum.sharesLeft, shares);
    const sharesBefore = await holds(who, before.shareUnit);
    expect(redeemErrors(before, sharesBefore, shares)).toEqual([]);
    await submit(who, await redeem(before, who, shares));
    expect(await holds(who, before.shareUnit)).toBe(sharesBefore - shares);
    paid += payout;
    return payout;
  }

  it("a Contributor redeems part of their Shares, then the rest", async () => {
    const first = await redeemAndCheck(contributor, 1n);
    expect(first).toBe((vaultTotal * 1n) / 12n);
    canvas = await reread(canvas);
    expect(canvas.datum).toEqual({ state: "sold", paymentAsset: ADA, fundsLeft: vaultTotal - first, sharesLeft: 11n });
    expect(lovelaceOf(canvas.stateUtxo)).toBe(3_000_000n + vaultTotal - first);

    const second = await redeemAndCheck(contributor, 3n);
    canvas = await reread(canvas);
    expect(canvas.datum).toEqual({
      state: "sold",
      paymentAsset: ADA,
      fundsLeft: vaultTotal - first - second,
      sharesLeft: 8n,
    });
  }, 300_000);

  it("the last holder empties the Vault and the state token is burned", async () => {
    if (canvas.datum.state !== "sold") throw new Error("not sold");
    await redeemAndCheck(creator, 8n);
    expect(paid).toBe(vaultTotal);
    const left = (await listCanvases(provider, script, NETWORK_ID)).filter((c) => c.id === canvas.id);
    expect(left).toEqual([]);
    expect(await getHoldings(provider, script, NETWORK_ID, creator.address)).not.toContainEqual(
      expect.objectContaining({ canvas: expect.objectContaining({ id: canvas.id }) }),
    );
  }, 300_000);
});
