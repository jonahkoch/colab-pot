import { existsSync } from "node:fs";

import {
  MeshWallet,
  TxBuilder,
  type UTxO,
  YaciProvider,
  deserializeAddress,
  guard,
  mint,
  output,
  spend,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type Canvas,
  type OpenCanvasDatum,
  buyParts,
  cancelParts,
  canvasDatumToData,
  canvasId,
  canvasScript,
  claimRequestScript,
  getCanvas,
  newCanvasDatum,
  nftName,
  openCanvasParts,
  raisePriceParts,
  redeemParts,
  redemptionPayout,
  saleSplit,
  shareName,
  shareUtxosOf,
  stateName,
} from "./canvas.js";
import {
  type ClaimRequestEntry,
  claimParts,
  listClaimRequests,
  requestClaimParts,
  withdrawRequestParts,
} from "./claims.js";
import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork } from "./node.js";
import {
  ADA,
  type ProtocolSettings,
  USDCX_PREPROD,
  defaultProtocolSettings,
  findSettingsUtxo,
  launchProtocolSettingsParts,
  protocolSettingsScript,
  settingsNftUnit,
} from "./settings.js";

// Ticket 08: the attack suite. One Canvas lifecycle (open, Claim, raise,
// Buyout, redeem) on a Yaci devnet, and at each stage every cheat from
// tickets 03-07 is tried and must be refused by the validators, plus the
// cross-stage cheats found in the security review (Claim, raise or Cancel
// on a Sold Vault; two Claim requests consumed by one Claim). The happy paths
// live in the per-ticket integration tests. Each attack builds a transaction
// and expects the build (which runs the scripts) to fail.
// Runs when a devnet is up (INDEXER_URL) and the blueprint is bundled.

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
type AnyParts = Parameters<TxBuilder["build"]>[0];

(canRun ? describe : describe.skip)("Attack suite on a Yaci devnet", () => {
  let provider: YaciProvider;
  let builder: TxBuilder;
  let creator: Account;
  let contributor: Account;
  let stranger: Account;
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
    stranger = await fundedAccount();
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

  /** Expect the validators to refuse this transaction. */
  const refused = (parts: AnyParts, payer: Account) =>
    expect(builder.build(parts, { payer: payer.wallet })).rejects.toThrow();

  /** The parts minus the Creator's signature guard (the first part). */
  const unsigned = <T,>(parts: T[]) => parts.slice(1);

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

  async function requestBy(who: Account, contribution = REMIX): Promise<ClaimRequestEntry> {
    const { hash } = await submit(
      who,
      requestClaimParts({
        canvas,
        settings: { claimRequestDeposit: DEPOSIT },
        contribution,
        parent: CID,
        claimant: who.address,
        networkId: NETWORK_ID,
      }),
    );
    const found = (await listClaimRequests(provider, NETWORK_ID, canvas)).find((r) => r.utxo.input.txHash === hash);
    if (!found) throw new Error("the Claim request was not found");
    return found;
  }

  /** The same Canvas, pretending its state UTxO still holds an Open datum. */
  const pretendOpen = (c: Canvas, patch: Partial<OpenCanvasDatum> = {}): Canvas => ({
    ...c,
    holdsNft: true,
    datum: { ...newCanvasDatum({ seedImage: CID, paymentAsset: ADA, askingPrice: PRICE, cap: 4 }, creator.keyHash), ...patch },
  });

  let canvas: Canvas;
  let r1: ClaimRequestEntry;
  let r2: ClaimRequestEntry;

  // ---------------------------------------------------------------- 03 Open

  it("03: refuses a Payment asset the Protocol settings don't allow", async () => {
    const [seed] = await provider.fetchAddressUTxOs(creator.address);
    const datum = newCanvasDatum({ seedImage: CID, paymentAsset: USDCX_PREPROD, askingPrice: PRICE, cap: 4 }, creator.keyHash);
    await refused(openParts(seed, datum), creator);
  }, 120_000);

  it("03: refuses a cap above the maximum", async () => {
    const [seed] = await provider.fetchAddressUTxOs(creator.address);
    const datum: OpenCanvasDatum = {
      ...newCanvasDatum({ seedImage: CID, paymentAsset: ADA, askingPrice: PRICE, cap: 30 }, creator.keyHash),
      cap: 31,
      sharesMinted: 1n << 30n,
    };
    await refused(openParts(seed, datum), creator);
  }, 120_000);

  it("03: refuses opening the same Canvas twice", async () => {
    const seed = (await provider.fetchAddressUTxOs(creator.address)).find((u) => u.input.outputIndex < 256)!;
    const datum = newCanvasDatum({ seedImage: CID, paymentAsset: ADA, askingPrice: PRICE, cap: 4 }, creator.keyHash);
    await submit(creator, openParts(seed, datum));
    canvas = await getCanvas(provider, script, NETWORK_ID, canvasId(seed.input));
    // Name every token after the spent seed, but spend a fresh UTxO: the policy requires the seed itself.
    const fresh = (await provider.fetchAddressUTxOs(creator.address)).find((u) => u.input.outputIndex < 256)!;
    const parts = openParts(seed, datum);
    parts[2] = spend.pubKey({ utxo: fresh });
    await refused(parts, creator);
  }, 240_000);

  // ---------------------------------------------------------------- 04 Claim

  it("04: refuses a Claim the Creator didn't sign", async () => {
    r1 = await requestBy(contributor);
    r2 = await requestBy(stranger);
    const parts = claimParts({ script, settingsUtxo, canvas, request: r1 });
    parts[0] = guard.pubKey({ keyHash: contributor.keyHash });
    await refused(parts, contributor);
  }, 240_000);

  it("04: refuses a Claim minting the wrong allotment", async () => {
    const lying = pretendOpen(canvas, { claimsMade: 0, sharesMinted: 0n });
    await refused(claimParts({ script, settingsUtxo, canvas: { ...lying, stateUtxo: canvas.stateUtxo }, request: r1 }), creator);
  }, 120_000);

  it("04: refuses one Claim that consumes two requests", async () => {
    const parts: AnyParts = [
      ...claimParts({ script, settingsUtxo, canvas, request: r1 }),
      spend.plutus({ utxo: r2.utxo, script: claimRequestScript(), redeemer: { data: { alternative: 1, fields: [] } } }),
    ];
    await refused(parts, creator);
  }, 120_000);

  it("04: refuses a withdrawal by anyone but the claimant", async () => {
    const forged = { ...r1, datum: { ...r1.datum, claimant: stranger.address } };
    await refused(withdrawRequestParts({ request: forged }), stranger);
  }, 120_000);

  it("04: refuses a Claim past the cap", async () => {
    await submit(creator, claimParts({ script, settingsUtxo, canvas, request: r1 }));
    canvas = await reread(canvas);
    expect(canvas.datum).toMatchObject({ claimsMade: 2, sharesMinted: 12n });
    const full = pretendOpen(canvas, { claimsMade: 3, sharesMinted: 14n });
    await refused(claimParts({ script, settingsUtxo, canvas: { ...full, stateUtxo: canvas.stateUtxo }, request: r2 }), creator);
  }, 240_000);

  // ---------------------------------------------------------------- 05 Raise price, Cancel

  it("05: refuses lowering the Asking price", async () => {
    await refused(raisePriceParts({ script, canvas, newPrice: PRICE - 1n }), creator);
  }, 120_000);

  it("05: refuses a raise the Creator didn't sign", async () => {
    await refused(unsigned(raisePriceParts({ script, canvas, newPrice: PRICE + 1n })), stranger);
  }, 120_000);

  it("05: refuses a Cancel while a Contributor still holds Shares", async () => {
    // The Creator burns only their own 8 Shares; 4 are with the Contributor.
    const parts = cancelParts({ script, canvas, shareUtxos: shareUtxosOf(await provider.fetchAddressUTxOs(creator.address), canvas) });
    const mintAt = parts.findIndex((p) => p.kind === "mint");
    parts[mintAt] = mint.plutus({
      script,
      redeemer: { data: { alternative: 2, fields: [canvas.id] } },
      assets: { [nftName(canvas.id)]: -1n, [stateName(canvas.id)]: -1n, [shareName(canvas.id)]: -8n },
    });
    await refused(parts, creator);
  }, 120_000);

  it("05: refuses a Cancel the Creator didn't sign", async () => {
    await refused(unsigned(cancelParts({ script, canvas, shareUtxos: [] })), stranger);
  }, 120_000);

  // ---------------------------------------------------------------- 06 Buy

  const buy = (c: Canvas, who: Account) => buyParts({ script, canvas: c, settingsUtxo, protocol, buyerAddress: who.address });

  it("06: refuses paying less than the Asking price", async () => {
    const cheap = { ...canvas, datum: { ...(canvas.datum as OpenCanvasDatum), askingPrice: PRICE - 1_000_000n } };
    await refused(buy(cheap, stranger), stranger);
  }, 120_000);

  it("06: refuses a Buy that skips the fee", async () => {
    const parts = buy(canvas, stranger).filter(
      (p) => !(p.kind === "output" && (p as { output: { address: string } }).output.address !== stranger.address && p.label !== "canvas-vault"),
    );
    await refused(parts, stranger);
  }, 120_000);

  it("06: refuses a Buy that keeps the Canvas NFT in the Vault", async () => {
    const { vault } = saleSplit(PRICE, protocol.feeBps);
    const parts = withVault(
      buy(canvas, stranger).slice(0, -1) as Parts,
      { lovelace: 3_000_000n + vault, [canvas.stateUnit]: 1n, [canvas.nftUnit]: 1n },
      canvasDatumToData({ state: "sold", paymentAsset: ADA, fundsLeft: vault, sharesLeft: 12n }),
    );
    await refused(parts, stranger);
  }, 120_000);

  it("06: the Creator buys out the Canvas (setup for the Sold-stage attacks)", async () => {
    await submit(creator, buy(canvas, creator));
    canvas = await reread(canvas);
    expect(canvas.datum).toMatchObject({ state: "sold", sharesLeft: 12n });
  }, 240_000);

  it("06: refuses buying a Sold Canvas", async () => {
    await refused(buy(pretendOpen(canvas), stranger).slice(0, -1), stranger);
  }, 120_000);

  // ---------------------------------------------------------------- Review: Open-only actions on a Vault

  it("review: refuses a Claim on a Sold Vault", async () => {
    await refused(claimParts({ script, settingsUtxo, canvas: pretendOpen(canvas, { claimsMade: 2, sharesMinted: 12n }), request: r2 }), creator);
  }, 120_000);

  it("review: refuses raising the price of a Sold Vault", async () => {
    await refused(raisePriceParts({ script, canvas: pretendOpen(canvas), newPrice: PRICE * 2n }), creator);
  }, 120_000);

  it("review: refuses cancelling a Vault (it would take the Contributor's cut)", async () => {
    // The Creator holds the NFT (Buyout) and their 8 Shares; burn those and take the Vault.
    const parts = cancelParts({
      script,
      canvas: pretendOpen(canvas, { sharesMinted: 8n }),
      shareUtxos: shareUtxosOf(await provider.fetchAddressUTxOs(creator.address), canvas),
    });
    await refused(parts, creator);
  }, 120_000);

  // ---------------------------------------------------------------- 07 Redeem

  it("07: refuses redeeming more Shares than the holder has", async () => {
    await refused(await redeem(canvas, contributor, 5n), contributor);
  }, 120_000);

  it("07: refuses taking more than the payout", async () => {
    if (canvas.datum.state !== "sold") throw new Error("not sold");
    const { fundsLeft } = canvas.datum;
    const payout = redemptionPayout(fundsLeft, 12n, 1n);
    const bad = withVault(
      await redeem(canvas, contributor, 1n),
      { lovelace: lovelaceOf(canvas.stateUtxo) - payout - 1_000_000n, [canvas.stateUnit]: 1n },
      canvasDatumToData({ state: "sold", paymentAsset: ADA, fundsLeft: fundsLeft - payout, sharesLeft: 11n }),
    );
    await refused(bad, contributor);
  }, 120_000);

  it("07: refuses burning fewer Shares than the Vault pays for", async () => {
    if (canvas.datum.state !== "sold") throw new Error("not sold");
    const { fundsLeft } = canvas.datum;
    const payout = redemptionPayout(fundsLeft, 12n, 2n);
    const bad = withVault(
      await redeem(canvas, contributor, 1n),
      { lovelace: lovelaceOf(canvas.stateUtxo) - payout, [canvas.stateUnit]: 1n },
      canvasDatumToData({ state: "sold", paymentAsset: ADA, fundsLeft: fundsLeft - payout, sharesLeft: 10n }),
    );
    await refused(bad, contributor);
  }, 120_000);

  it("07: refuses redeeming before a Sale", async () => {
    const open = await openCanvas();
    const pretend: Canvas = { ...open, datum: { state: "sold", paymentAsset: ADA, fundsLeft: 0n, sharesLeft: 8n } };
    await refused(await redeem(pretend, creator, 2n), creator);
  }, 240_000);
});
