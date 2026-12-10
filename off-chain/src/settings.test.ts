import {
  type Data,
  deserializeDatum,
  pubKeyAddress,
  resolveFingerprint,
  resolveScriptHash,
  serializeAddressObj,
  serializeData,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "./contract.js";
import {
  ADA,
  MAX_CONTRIBUTOR_CAP,
  type ProtocolSettings,
  USDCX_PREPROD,
  decodeSettingsDatum,
  defaultProtocolSettings,
  encodeSettingsDatum,
  protocolSettingsFromPlutusJson,
  protocolSettingsScript,
  protocolSettingsToData,
  validateProtocolSettings,
} from "./settings.js";

// A base address (payment key + stake key), as a typical wallet has.
const FEE_ADDRESS = serializeAddressObj(pubKeyAddress("ab".repeat(28), "cd".repeat(28)), 0);

const good: ProtocolSettings = {
  allowedPaymentAssets: [ADA, USDCX_PREPROD],
  maxCap: 30,
  claimRequestDeposit: 2_000_000n,
  feeBps: 100,
  feeAddress: FEE_ADDRESS,
};

/** Data → CBOR → Plutus JSON, as a datum read back from chain arrives. */
const roundTrip = (d: Data) => deserializeDatum(serializeData(d, "Mesh"));

describe("USDCx preprod asset", () => {
  it("is Circle's listed asset (ADR 0003)", () => {
    expect(resolveFingerprint(USDCX_PREPROD.policyId, USDCX_PREPROD.assetName)).toBe(
      "asset1ejelsh8crza8dyghxzsjhkjqutzr7q3dnregng",
    );
  });
});

describe("defaultProtocolSettings", () => {
  it("allows tADA only on a devnet", () => {
    const s = defaultProtocolSettings({ network: "devnet", feeAddress: FEE_ADDRESS });
    expect(s.allowedPaymentAssets).toEqual([ADA]);
  });

  it("allows tADA and USDCx on preprod", () => {
    const s = defaultProtocolSettings({ network: "preprod", feeAddress: FEE_ADDRESS });
    expect(s.allowedPaymentAssets).toEqual([ADA, USDCX_PREPROD]);
  });

  it("uses cap 30, a 2 ADA Claim request deposit and a 1% fee", () => {
    const s = defaultProtocolSettings({ network: "preprod", feeAddress: FEE_ADDRESS });
    expect(s).toMatchObject({
      maxCap: MAX_CONTRIBUTOR_CAP,
      claimRequestDeposit: 2_000_000n,
      feeBps: 100,
      feeAddress: FEE_ADDRESS,
    });
    expect(validateProtocolSettings(s)).toEqual([]);
  });
});

describe("validateProtocolSettings mirrors the on-chain predicate", () => {
  it.each([
    ["no payment assets", { allowedPaymentAssets: [] }],
    ["a repeated payment asset", { allowedPaymentAssets: [ADA, ADA] }],
    ["cap 0", { maxCap: 0 }],
    ["cap 31", { maxCap: 31 }],
    ["a zero deposit", { claimRequestDeposit: 0n }],
    ["a negative fee", { feeBps: -1 }],
    ["a fee above 100%", { feeBps: 10_001 }],
  ])("rejects %s", (_, patch) => {
    expect(validateProtocolSettings({ ...good, ...patch })).not.toEqual([]);
  });

  it("accepts good settings", () => {
    expect(validateProtocolSettings(good)).toEqual([]);
  });
});

describe("encoding", () => {
  it("round-trips Protocol settings through chain Data", () => {
    const json = roundTrip(protocolSettingsToData(good));
    expect(protocolSettingsFromPlutusJson(json, 0)).toEqual(good);
  });

  it("refuses to encode invalid settings", () => {
    expect(() => protocolSettingsToData({ ...good, maxCap: 31 })).toThrow(/cap/i);
  });

  it("round-trips a Settings datum with a pending proposal", () => {
    const next = { ...good, feeBps: 50 };
    const datum = encodeSettingsDatum({ current: good, next, nextApply: 1_700_000_000_000 });
    const cbor = serializeData(
      { alternative: 0, fields: [datum.current, { alternative: 0, fields: [datum.next!] }, { alternative: 0, fields: [datum.nextApply!] }] },
      "Mesh",
    );
    expect(decodeSettingsDatum(cbor, 0)).toEqual({
      current: good,
      next,
      nextApply: 1_700_000_000_000,
    });
  });
});

describe("protocolSettingsScript", () => {
  it.skipIf(bundledBlueprint === null)(
    "parameterizes the blueprint's protocol_settings validator per seed",
    () => {
      const base = {
        proposeAuth: { kind: "key" as const, hash: "11".repeat(28) },
        applyAuth: { kind: "key" as const, hash: "22".repeat(28) },
        applyDelay: 4_000,
      };
      const a = protocolSettingsScript({ ...base, seedUtxo: { txHash: "00".repeat(32), outputIndex: 0 } });
      const b = protocolSettingsScript({ ...base, seedUtxo: { txHash: "00".repeat(32), outputIndex: 1 } });
      expect(a.version).toBe("V3");
      expect(resolveScriptHash(a.code, "V3")).not.toBe(resolveScriptHash(b.code, "V3"));
    },
  );
});
