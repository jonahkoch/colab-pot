import { existsSync } from "node:fs";

import {
  MeshWallet,
  TxBuilder,
  type UTxO,
  YaciProvider,
  deserializeAddress,
  guard,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import {
  type Canvas,
  canvasId,
  canvasScript,
  getCanvas,
  newCanvasDatum,
  openCanvasParts,
  shareAllotment,
  totalShares,
} from "./canvas.js";
import {
  type ClaimRequestEntry,
  claimParts,
  getClaimHistory,
  listClaimRequests,
  remixTree,
  requestClaimParts,
  withdrawRequestParts,
} from "./claims.js";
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

// Devnet end-to-end test for ticket 04: Contributors request Claims with the
// deposit, the Creator approves them (each minting the next Halving allotment
// to the claimant and returning the deposit), the Creator Claims again, a
// claimant withdraws, and the ledger refuses a Claim without the Creator's
// signature, a wrong allotment, a Claim past the cap and a withdrawal by
// someone else. Runs when a devnet is up (INDEXER_URL) and the blueprint is bundled.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const NETWORK_ID = 0 as const;
const SEED_CID = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const remixCid = (n: number) => `bafkreiremix${String(n).padStart(3, "0")}remixremixremixremixremixremixremixremix`;
const DEPOSIT = 2_000_000n;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Account = { wallet: MeshWallet; address: string; keyHash: string };

(canRun ? describe : describe.skip)("Request and approve Claims on a Yaci devnet", () => {
  let provider: YaciProvider;
  let builder: TxBuilder;
  let creator: Account;
  let contributor: Account;
  let stranger: Account;
  let script: ReturnType<typeof canvasScript>;
  let settingsUtxo: UTxO;
  let canvasIdHex: string;
  const CAP = 4;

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
    for (const ada of ["10", "1000"]) await topup(address, ada);
    for (let i = 0; i < 60; i++) {
      if ((await provider.fetchAddressUTxOs(address)).length >= 2) break;
      await wait(1000);
    }
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  }

  type Parts = Parameters<TxBuilder["build"]>[0];

  async function submit(payer: Account, parts: Parts) {
    const built = await builder.build(parts, { payer: payer.wallet });
    const signed = await payer.wallet.signTx(built.tx, true);
    const hash = await payer.wallet.submitTx(signed);
    const outputs = await confirmed(hash);
    return { built, hash, outputs };
  }

  const canvas = () => getCanvas(provider, script, NETWORK_ID, canvasIdHex);

  async function holding(address: string, unit: string): Promise<bigint> {
    return (await provider.fetchAddressUTxOs(address))
      .flatMap((u) => u.output.amount)
      .filter((a) => a.unit === unit)
      .reduce((s, a) => s + BigInt(a.quantity), 0n);
  }

  async function request(by: Account, n: number, parent = SEED_CID): Promise<ClaimRequestEntry> {
    const c = await canvas();
    const { hash } = await submit(
      by,
      requestClaimParts({
        canvas: c,
        settings: { claimRequestDeposit: DEPOSIT },
        contribution: remixCid(n),
        parent,
        claimant: by.address,
        networkId: NETWORK_ID,
      }),
    );
    const found = (await listClaimRequests(provider, NETWORK_ID, c)).find((r) => r.utxo.input.txHash === hash);
    if (!found) throw new Error("the new Claim request was not found");
    return found;
  }

  const approve = async (c: Canvas, r: ClaimRequestEntry) =>
    submit(creator, claimParts({ script, settingsUtxo, canvas: c, request: r }));

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    creator = await fundedAccount();
    contributor = await fundedAccount();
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

    // Protocol settings: tADA only, max cap 30, a 2 ADA Claim request deposit.
    const [seed] = await creator.wallet.getUtxos();
    const settings = protocolSettingsScript({
      seedUtxo: seed.input,
      proposeAuth: { kind: "key", hash: creator.keyHash },
      applyAuth: { kind: "key", hash: creator.keyHash },
      applyDelay: 4_000,
    });
    const protocol = defaultProtocolSettings({ network: "devnet", feeAddress: creator.address });
    expect(protocol.claimRequestDeposit).toBe(DEPOSIT);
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

    // A Canvas with cap 4: 16 Shares, the Creator holds 8.
    const canvasSeed = (await provider.fetchAddressUTxOs(creator.address)).find((u) => u.input.outputIndex < 256)!;
    const datum = newCanvasDatum(
      { seedImage: SEED_CID, paymentAsset: ADA, askingPrice: 100_000_000n, cap: CAP },
      creator.keyHash,
    );
    await submit(
      creator,
      openCanvasParts({
        script,
        settingsUtxo,
        seedUtxo: canvasSeed,
        creator: creator.keyHash,
        creatorAddress: creator.address,
        datum,
        networkId: NETWORK_ID,
      }),
    );
    canvasIdHex = canvasId(canvasSeed.input);
  }, 300_000);

  let first: ClaimRequestEntry;

  it("a Contributor requests a Claim, locking the deposit", async () => {
    first = await request(contributor, 1);
    // The deposit, raised to the request's min-UTxO when that is higher.
    expect(first.deposit).toBeGreaterThanOrEqual(DEPOSIT);
    expect(first.datum).toMatchObject({ contribution: remixCid(1), parent: SEED_CID, claimant: contributor.address });
  }, 180_000);

  it("refuses a Claim without the Creator's signature", async () => {
    const c = await canvas();
    const parts = claimParts({ script, settingsUtxo, canvas: c, request: first });
    parts[0] = guard.pubKey({ keyHash: contributor.keyHash });
    await expect(builder.build(parts, { payer: contributor.wallet })).rejects.toThrow();
  }, 120_000);

  it("refuses a Claim minting the wrong allotment", async () => {
    // Pretend this is the Creator's first Claim (8 Shares, not 4).
    const c = await canvas();
    if (c.datum.state !== "open") throw new Error("expected Open");
    const lying = { ...c, datum: { ...c.datum, claimsMade: 0, sharesMinted: 0n } };
    const parts = claimParts({ script, settingsUtxo, canvas: lying, request: first });
    await expect(builder.build(parts, { payer: creator.wallet })).rejects.toThrow();
  }, 120_000);

  it("the Creator approves: the Contributor gets 2^(cap-2) Shares and the deposit back", async () => {
    const before = await canvas();
    const lovelaceBefore = await holding(contributor.address, "lovelace");
    const { outputs } = await approve(before, first);

    expect(await holding(contributor.address, before.shareUnit)).toBe(shareAllotment(CAP, 1)); // 4
    // The deposit came back in the claimant's output.
    const paid = outputs.find((o) => o.output.address === contributor.address)!;
    expect(BigInt(paid.output.amount.find((a) => a.unit === "lovelace")!.quantity)).toBe(first.deposit);
    expect(await holding(contributor.address, "lovelace")).toBe(lovelaceBefore + first.deposit);

    const after = await canvas();
    expect(after.datum).toMatchObject({ claimsMade: 2, sharesMinted: 12n });
    expect(after.holdsNft).toBe(true);
    expect(await listClaimRequests(provider, NETWORK_ID, after)).toHaveLength(0);
  }, 180_000);

  it("the Creator Claims again for a new Contribution", async () => {
    const mine = await request(creator, 2, remixCid(1));
    const c = await canvas();
    const sharesBefore = await holding(creator.address, c.shareUnit);
    await approve(c, mine);
    expect(await holding(creator.address, c.shareUnit)).toBe(sharesBefore + shareAllotment(CAP, 2)); // + 2
    expect((await canvas()).datum).toMatchObject({ claimsMade: 3, sharesMinted: 14n });
  }, 240_000);

  it("only the claimant can withdraw a request, and gets the deposit back", async () => {
    const pending = await request(contributor, 3);
    await expect(
      builder.build(withdrawRequestParts({ request: { ...pending, datum: { ...pending.datum, claimant: stranger.address } } }), {
        payer: stranger.wallet,
      }),
    ).rejects.toThrow();

    const lovelaceBefore = await holding(contributor.address, "lovelace");
    const { built } = await submit(contributor, withdrawRequestParts({ request: pending }));
    expect(await listClaimRequests(provider, NETWORK_ID, await canvas())).toHaveLength(0);
    expect(await holding(contributor.address, "lovelace")).toBe(lovelaceBefore + pending.deposit - BigInt(built.fee));
  }, 240_000);

  it("takes the last Claim (one Share), then refuses a Claim past the cap", async () => {
    const last = await request(contributor, 4, remixCid(2));
    await approve(await canvas(), last);
    const full = await canvas();
    expect(full.datum).toMatchObject({ claimsMade: CAP, sharesMinted: totalShares(CAP) - 1n });

    const extra = await request(contributor, 5);
    if (full.datum.state !== "open") throw new Error("expected Open");
    // claimParts refuses to compute an allotment past the cap; pretend one Claim is left.
    const lying = { ...full, datum: { ...full.datum, claimsMade: CAP - 1, sharesMinted: totalShares(CAP) - 2n } };
    await expect(
      builder.build(claimParts({ script, settingsUtxo, canvas: lying, request: extra }), { payer: creator.wallet }),
    ).rejects.toThrow();
    // The request can still be withdrawn.
    await submit(contributor, withdrawRequestParts({ request: extra }));
  }, 300_000);

  it("reads the Claim history and the remix tree", async () => {
    const c = await canvas();
    const history = await getClaimHistory(provider as never, c, NETWORK_ID);
    // Yaci Store may not serve asset transactions / tx UTxOs; check when it does.
    if (history.length > 0) {
      expect(history.map((h) => h.claimIndex)).toEqual([1, 2, 3]);
      expect(history.map((h) => h.shares)).toEqual([4n, 2n, 1n]);
      const d = c.datum;
      if (d.state === "open") expect(history.every((h) => h.approver === d.creator)).toBe(true);
      const tree = remixTree(SEED_CID, history, []);
      expect(tree.children.map((n) => n.cid)).toEqual([remixCid(1)]);
      expect(tree.children[0].children.map((n) => n.cid)).toEqual([remixCid(2)]);
    } else {
      console.warn("Claim history: the devnet indexer returned no asset transactions / tx UTxOs");
    }
  }, 120_000);
});
