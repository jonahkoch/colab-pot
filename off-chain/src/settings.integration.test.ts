import { existsSync } from "node:fs";

import { slotStart } from "@contracts-library/meshjs";
import {
  type Data,
  MeshWallet,
  TxBuilder,
  type UTxO,
  YaciProvider,
  deserializeAddress,
  output,
} from "@meshsdk/core";
import { proposeParts } from "@contracts-library/meshjs";
import { config as loadDotenv } from "dotenv";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork } from "./node.js";
import {
  ADA,
  type ProtocolSettings,
  applyProtocolSettingsParts,
  defaultProtocolSettings,
  encodeSettingsDatum,
  findSettingsUtxo,
  launchProtocolSettingsParts,
  proposeProtocolSettingsParts,
  protocolSettingsScript,
  readSettingsUtxo,
  settingsNftUnit,
  settingsReferenceInput,
} from "./settings.js";

// Devnet end-to-end test for ticket 02: deploy the Protocol settings instance
// (ContractsLibrary Settings + our protocol_settings validator), read every
// setting back through a reference input, and change it only by propose then
// delayed apply. Runs when a devnet is up (INDEXER_URL) and the blueprint is
// bundled; skips otherwise, like contract.integration.test.ts.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const NETWORK_ID = 0 as const;
/** Short apply delay so the test can wait it out. */
const APPLY_DELAY_MS = 4_000;
/** Short propose validity window: the delay counts from its end. */
const PROPOSE_TTL_MS = 10_000;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Account = { wallet: MeshWallet; address: string; keyHash: string };

(canRun ? describe : describe.skip)("Protocol settings on a Yaci devnet", () => {
  let provider: YaciProvider;
  let builder: TxBuilder;
  let applier: Account;
  let proposer: Account;

  async function chainNowMs(): Promise<number> {
    const block = await provider.get("blocks/latest");
    return Number(block.time) * 1000;
  }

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
    await topup(address, "10");
    await topup(address, "1000");
    for (let i = 0; i < 60; i++) {
      if ((await provider.fetchAddressUTxOs(address)).length >= 2) break;
      await wait(1000);
    }
    return { wallet, address, keyHash: deserializeAddress(address).pubKeyHash };
  }

  /** Build `parts` with `payer` paying, sign, submit, and wait for it. */
  async function submit(payer: Account, parts: Parameters<TxBuilder["build"]>[0]) {
    const built = await builder.build(parts, { payer: payer.wallet });
    const signed = await payer.wallet.signTx(built.tx, true);
    const hash = await payer.wallet.submitTx(signed);
    const outputs = await confirmed(hash);
    return { built, hash, outputs };
  }

  // One instance shared by the steps below, in order.
  let script: ReturnType<typeof protocolSettingsScript>;
  let launched: ProtocolSettings;

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    applier = await fundedAccount();
    proposer = await fundedAccount();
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
  }, 120_000);

  it("deploys one Settings instance holding the launch values", async () => {
    const [seed] = await applier.wallet.getUtxos();
    script = protocolSettingsScript({
      seedUtxo: seed.input,
      proposeAuth: { kind: "key", hash: proposer.keyHash },
      applyAuth: { kind: "key", hash: applier.keyHash },
      applyDelay: APPLY_DELAY_MS,
    });
    launched = defaultProtocolSettings({ network: "devnet", feeAddress: applier.address });

    await submit(
      applier,
      launchProtocolSettingsParts({
        script,
        seedUtxo: seed,
        settings: launched,
        applyAuth: { kind: "key", hash: applier.keyHash },
        networkId: NETWORK_ID,
      }),
    );

    const utxo = await findSettingsUtxo(provider, script, NETWORK_ID);
    expect(utxo.output.amount.find((a) => a.unit === settingsNftUnit(script))?.quantity).toBe("1");
    expect(readSettingsUtxo(utxo, NETWORK_ID)).toEqual({
      current: launched,
      next: null,
      nextApply: null,
    });
  }, 120_000);

  it("reads every setting back through a reference input", async () => {
    const settingsUtxo = await findSettingsUtxo(provider, script, NETWORK_ID);
    const { built, hash } = await submit(proposer, [
      settingsReferenceInput(settingsUtxo),
      output({ address: proposer.address, value: { lovelace: 2_000_000n } }),
    ]);

    // The confirmed transaction carried the Settings UTxO as a reference
    // input (Yaci Store's tx endpoint doesn't list reference inputs, so check
    // the built body)...
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(built.referenceInputs.map((u) => `${u.txHash}#${u.outputIndex}`)).toEqual([
      `${settingsUtxo.input.txHash}#${settingsUtxo.input.outputIndex}`,
    ]);

    // ...left it unspent...
    const after = await findSettingsUtxo(provider, script, NETWORK_ID);
    expect(after.input).toEqual(settingsUtxo.input);

    // ...and every setting decodes from it.
    const { current } = readSettingsUtxo(after, NETWORK_ID);
    expect(current.allowedPaymentAssets).toEqual([ADA]);
    expect(current.maxCap).toBe(30);
    expect(current.claimRequestDeposit).toBe(2_000_000n);
    expect(current.feeBps).toBe(100);
    expect(current.feeAddress).toBe(applier.address);
  }, 120_000);

  it("rejects a proposal the validator would not admit", async () => {
    const settingsUtxo = await findSettingsUtxo(provider, script, NETWORK_ID);
    // Bypass our encoder's guard: hand the library a cap of 31 directly.
    const bad = encodeSettingsDatum({ current: launched, next: null, nextApply: null }).current as {
      alternative: number;
      fields: Data[];
    };
    const cap31: Data = { alternative: 0, fields: [bad.fields[0], 31, ...bad.fields.slice(2)] };
    const validFrom = slotStart(builder, await chainNowMs());
    await expect(
      builder.build(
        proposeParts({
          script,
          settingsUtxo,
          datum: encodeSettingsDatum(readSettingsUtxo(settingsUtxo, NETWORK_ID)),
          newValue: cap31,
          validFrom,
          proposeAuth: { kind: "key", hash: proposer.keyHash },
          applyDelay: APPLY_DELAY_MS,
          ttlMs: PROPOSE_TTL_MS,
        }),
        { payer: proposer.wallet },
      ),
    ).rejects.toThrow();
  }, 120_000);

  it("changes settings only by propose, then apply after the delay", async () => {
    const proposed: ProtocolSettings = { ...launched, feeBps: 50, claimRequestDeposit: 3_000_000n };

    // Propose: stages the change; current is untouched.
    await submit(
      proposer,
      proposeProtocolSettingsParts({
        script,
        settingsUtxo: await findSettingsUtxo(provider, script, NETWORK_ID),
        networkId: NETWORK_ID,
        proposed,
        validFrom: slotStart(builder, await chainNowMs()),
        proposeAuth: { kind: "key", hash: proposer.keyHash },
        applyDelay: APPLY_DELAY_MS,
        ttlMs: PROPOSE_TTL_MS,
      }),
    );
    const staged = readSettingsUtxo(await findSettingsUtxo(provider, script, NETWORK_ID), NETWORK_ID);
    expect(staged.current).toEqual(launched);
    expect(staged.next).toEqual(proposed);
    expect(staged.nextApply).not.toBeNull();

    // Apply too early: refused before anything is submitted.
    const stagedUtxo = await findSettingsUtxo(provider, script, NETWORK_ID);
    expect(() =>
      applyProtocolSettingsParts({
        script,
        settingsUtxo: stagedUtxo,
        networkId: NETWORK_ID,
        validFrom: staged.nextApply! - 1_000,
        applyAuth: { kind: "key", hash: applier.keyHash },
      }),
    ).toThrow(/before next_apply/);

    // Apply after the delay: the proposal becomes current.
    while ((await chainNowMs()) < staged.nextApply! + 1_000) await wait(1000);
    await submit(
      applier,
      applyProtocolSettingsParts({
        script,
        settingsUtxo: stagedUtxo,
        networkId: NETWORK_ID,
        validFrom: slotStart(builder, await chainNowMs()),
        applyAuth: { kind: "key", hash: applier.keyHash },
      }),
    );
    expect(readSettingsUtxo(await findSettingsUtxo(provider, script, NETWORK_ID), NETWORK_ID)).toEqual({
      current: proposed,
      next: null,
      nextApply: null,
    });
  }, 180_000);
});
