// coLab Pot Protocol settings, held in one ContractsLibrary Settings instance.
//
// The Settings contract (launch, propose / delayed apply, close) and its MeshJS
// transaction parts are ContractsLibrary's (@contracts-library/meshjs). This
// module adds what is coLab-specific: the ProtocolSettings value, its Data
// encoding (mirroring on-chain/lib/colab/settings.ak), the parameterized
// `protocol_settings` script from our blueprint, and reading the instance back.
// See spec/PROTOCOL_SETTINGS.md.

import {
  type Credential,
  SETTINGS_TOKEN_NAME,
  type SettingsDatum,
  addressToData,
  applyParts,
  launchParts,
  paramsToData,
  proposeParts,
  settingsScriptAddress,
} from "@contracts-library/meshjs";
import {
  type Data,
  type IFetcher,
  type PlutusScript,
  type TxInput,
  type UTxO,
  applyParamsToScript,
  deserializeDatum,
  referenceInput,
  resolveScriptHash,
  scriptAddress,
  serializeAddressObj,
} from "@meshsdk/core";

import { type Blueprint, bundledBlueprint, findValidator } from "./contract.js";

/** The largest Contributor cap any Canvas may use: 2^30 Shares (ADR 0001). */
export const MAX_CONTRIBUTOR_CAP = 30;

/** Basis-point denominator: a `feeBps` of 100 is 1%. */
export const BPS_DENOMINATOR = 10_000;

/** An asset a Canvas may be priced in. Hex policy id and asset name. */
export type PaymentAsset = { policyId: string; assetName: string };

/** ADA (tADA on test networks): the empty policy id and asset name. */
export const ADA: PaymentAsset = { policyId: "", assetName: "" };

/**
 * Circle's USDCx test asset on preprod, asset1ejelsh8crza8dyghxzsjhkjqutzr7q3dnregng
 * (ADR 0003). Policy id and name from preprod Koios `asset_list`.
 */
export const USDCX_PREPROD: PaymentAsset = {
  policyId: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66",
  assetName: "5553444378", // "USDCx"
};

/** Protocol-wide settings: the `current` value of the Settings instance. */
export type ProtocolSettings = {
  /** Payment assets a Creator may choose for a Canvas. Non-empty, no repeats. */
  allowedPaymentAssets: PaymentAsset[];
  /** Largest Contributor cap a Canvas may set, 1..=30. */
  maxCap: number;
  /** Lovelace a Contributor locks with a Claim request. Positive. */
  claimRequestDeposit: bigint;
  /** Protocol fee on each Sale in basis points, 0..=10000 (100 = 1%). */
  feeBps: number;
  /** Bech32 address the protocol fee is paid to. */
  feeAddress: string;
};

export type SettingsNetwork = "devnet" | "preview" | "preprod" | "mainnet";

/**
 * The launch values from SPEC.md: cap 30, a 2 ADA Claim request deposit, a 1%
 * fee. tADA is always allowed; USDCx only on preprod, where it exists.
 */
export function defaultProtocolSettings(opts: {
  network: SettingsNetwork;
  feeAddress: string;
}): ProtocolSettings {
  return {
    allowedPaymentAssets: opts.network === "preprod" ? [ADA, USDCX_PREPROD] : [ADA],
    maxCap: MAX_CONTRIBUTOR_CAP,
    claimRequestDeposit: 2_000_000n,
    feeBps: 100,
    feeAddress: opts.feeAddress,
  };
}

/**
 * Why `s` would be rejected on chain (colab/settings.is_valid); empty when it
 * is admissible.
 */
export function validateProtocolSettings(s: ProtocolSettings): string[] {
  const errors: string[] = [];
  if (s.allowedPaymentAssets.length === 0) errors.push("no allowed Payment assets");
  const keys = s.allowedPaymentAssets.map((a) => `${a.policyId}.${a.assetName}`);
  if (new Set(keys).size !== keys.length) errors.push("a Payment asset is listed twice");
  if (!Number.isInteger(s.maxCap) || s.maxCap < 1 || s.maxCap > MAX_CONTRIBUTOR_CAP)
    errors.push(`max Contributor cap must be 1..${MAX_CONTRIBUTOR_CAP}`);
  if (s.claimRequestDeposit <= 0n) errors.push("Claim request deposit must be positive");
  if (!Number.isInteger(s.feeBps) || s.feeBps < 0 || s.feeBps > BPS_DENOMINATOR)
    errors.push(`fee must be 0..${BPS_DENOMINATOR} basis points`);
  return errors;
}

// ------------------------------------------------------------ Data encoding

/**
 * `ProtocolSettings` as on-chain Data:
 * Constr 0 [List<Constr 0 [policy, name]>, max_cap, deposit, fee_bps, Address].
 * Throws on a value the validator would reject.
 */
export function protocolSettingsToData(s: ProtocolSettings): Data {
  const errors = validateProtocolSettings(s);
  if (errors.length > 0) throw new Error(`Invalid Protocol settings: ${errors.join("; ")}`);
  return {
    alternative: 0,
    fields: [
      s.allowedPaymentAssets.map((a) => ({ alternative: 0, fields: [a.policyId, a.assetName] })),
      s.maxCap,
      s.claimRequestDeposit,
      s.feeBps,
      addressToData(s.feeAddress),
    ],
  };
}

/** Plutus JSON, as `deserializeDatum` returns it. */
type PlutusJson =
  | { constructor: number | bigint; fields: PlutusJson[] }
  | { int: number | bigint }
  | { bytes: string }
  | { list: PlutusJson[] }
  | { map: { k: PlutusJson; v: PlutusJson }[] };

function constr(j: unknown, what: string): { index: number; fields: PlutusJson[] } {
  const c = j as { constructor?: number | bigint; fields?: PlutusJson[] };
  if (c?.constructor === undefined || !Array.isArray(c.fields))
    throw new Error(`Expected a constructor for ${what}`);
  return { index: Number(c.constructor), fields: c.fields };
}

function int(j: unknown, what: string): bigint {
  const i = (j as { int?: number | bigint })?.int;
  if (i === undefined) throw new Error(`Expected an integer for ${what}`);
  return BigInt(i);
}

function bytes(j: unknown, what: string): string {
  const b = (j as { bytes?: string })?.bytes;
  if (b === undefined) throw new Error(`Expected bytes for ${what}`);
  return b;
}

function list(j: unknown, what: string): PlutusJson[] {
  const l = (j as { list?: PlutusJson[] })?.list;
  if (!Array.isArray(l)) throw new Error(`Expected a list for ${what}`);
  return l;
}

/** Decode `ProtocolSettings` from Plutus JSON; `networkId` renders the fee address. */
export function protocolSettingsFromPlutusJson(json: unknown, networkId: 0 | 1): ProtocolSettings {
  const { index, fields } = constr(json, "ProtocolSettings");
  if (index !== 0 || fields.length !== 5) throw new Error("Not a ProtocolSettings value");
  const [assets, maxCap, deposit, feeBps, feeAddress] = fields;
  return {
    allowedPaymentAssets: list(assets, "allowed_payment_assets").map((a) => {
      const pa = constr(a, "PaymentAsset");
      return { policyId: bytes(pa.fields[0], "policy_id"), assetName: bytes(pa.fields[1], "asset_name") };
    }),
    maxCap: Number(int(maxCap, "max_cap")),
    claimRequestDeposit: int(deposit, "claim_request_deposit"),
    feeBps: Number(int(feeBps, "fee_bps")),
    // Plutus JSON for an Address is exactly Mesh's PubKeyAddress / ScriptAddress.
    feeAddress: serializeAddressObj(feeAddress as never, networkId),
  };
}

/** The Settings datum, with its values decoded. */
export type ProtocolSettingsDatum = {
  current: ProtocolSettings;
  next: ProtocolSettings | null;
  /** POSIX ms from which `next` may be applied. */
  nextApply: number | null;
};

function optional<T>(j: unknown, what: string, decode: (v: PlutusJson) => T): T | null {
  const { index, fields } = constr(j, what);
  return index === 0 ? decode(fields[0]) : null;
}

/** Decode a Settings UTxO's inline datum (CBOR hex). */
export function decodeSettingsDatum(cborHex: string, networkId: 0 | 1): ProtocolSettingsDatum {
  const { fields } = constr(deserializeDatum(cborHex), "SettingsDatum");
  if (fields.length !== 3) throw new Error("Not a SettingsDatum");
  return {
    current: protocolSettingsFromPlutusJson(fields[0], networkId),
    next: optional(fields[1], "next", (v) => protocolSettingsFromPlutusJson(v, networkId)),
    nextApply: optional(fields[2], "next_apply", (v) => Number(int(v, "next_apply"))),
  };
}

/** The library's `SettingsDatum` (Mesh Data values) for a decoded datum. */
export function encodeSettingsDatum(d: ProtocolSettingsDatum): SettingsDatum {
  return {
    current: protocolSettingsToData(d.current),
    next: d.next === null ? null : protocolSettingsToData(d.next),
    nextApply: d.nextApply,
  };
}

// ------------------------------------------------------------ The instance

/** Deploy-time parameters of the instance; baked into its script hash. */
export type ProtocolSettingsParams = {
  /** One-shot seed the launch spends, making the Settings NFT unique. */
  seedUtxo: TxInput;
  /** Who may propose a change. */
  proposeAuth: Credential;
  /** Who may launch, apply a matured proposal, and close. */
  applyAuth: Credential;
  /** Minimum ms between a proposal landing and its apply. */
  applyDelay: number;
};

export const PROTOCOL_SETTINGS_VALIDATOR = "protocol_settings.protocol_settings.spend";

/** Our `protocol_settings` validator from the blueprint, parameterized. */
export function protocolSettingsScript(
  params: ProtocolSettingsParams,
  blueprint: Blueprint | null = bundledBlueprint,
): PlutusScript {
  if (blueprint === null)
    throw new Error("No blueprint bundled: run the on-chain `just build` first.");
  const code = applyParamsToScript(
    findValidator(blueprint, PROTOCOL_SETTINGS_VALIDATOR),
    paramsToData({ ...params, settingsTokenName: SETTINGS_TOKEN_NAME }),
    "Mesh",
  );
  return { code, version: "V3" };
}

/** Unit (policy id + name) of the instance's Settings NFT. */
export function settingsNftUnit(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version) + SETTINGS_TOKEN_NAME;
}

/**
 * Unit of the Settings NFT from the instance's policy id alone: what a
 * frontend is configured with (the script is minting policy and validator).
 */
export function settingsNftUnitFromPolicy(policyId: string): string {
  return policyId + SETTINGS_TOKEN_NAME;
}

/** Address of the Settings UTxO from the policy id (script, no stake part). */
export function settingsAddressFromPolicy(policyId: string, networkId: 0 | 1): string {
  return serializeAddressObj(scriptAddress(policyId), networkId);
}

/** Bech32 address of the Settings UTxO. */
export function protocolSettingsAddress(script: PlutusScript, networkId: 0 | 1): string {
  return settingsScriptAddress(script, networkId);
}

/** The Settings UTxO: the one at the script address holding the NFT. */
export async function findSettingsUtxo(
  fetcher: IFetcher,
  script: PlutusScript,
  networkId: 0 | 1,
): Promise<UTxO> {
  const unit = settingsNftUnit(script);
  const utxos = await fetcher.fetchAddressUTxOs(protocolSettingsAddress(script, networkId));
  const found = utxos.filter((u) =>
    u.output.amount.some((a) => a.unit === unit && a.quantity === "1"),
  );
  if (found.length !== 1)
    throw new Error(`Expected one Settings UTxO holding ${unit}, found ${found.length}`);
  return found[0];
}

/** Decode the datum of a Settings UTxO. */
export function readSettingsUtxo(utxo: UTxO, networkId: 0 | 1): ProtocolSettingsDatum {
  const datum = utxo.output.plutusData;
  if (!datum) throw new Error("The Settings UTxO carries no inline datum");
  return decodeSettingsDatum(datum, networkId);
}

// ------------------------------------------------------- Transaction parts
// Thin wrappers over ContractsLibrary's parts: they encode ProtocolSettings and
// pass everything else through. Build them with a Mesh `TxBuilder`.

/**
 * Lovelace locked with the Settings NFT. Propose and Apply keep the value
 * unchanged, but a pending proposal roughly doubles the datum, so this must
 * cover min-UTxO for `current` and `next` together (about 1.6 ADA for
 * `current` alone with the launch values).
 */
export const SETTINGS_UTXO_LOVELACE = 5_000_000n;

export function launchProtocolSettingsParts(p: {
  script: PlutusScript;
  seedUtxo: UTxO;
  settings: ProtocolSettings;
  applyAuth: Credential;
  networkId: 0 | 1;
  /** Default `SETTINGS_UTXO_LOVELACE`. */
  lovelace?: bigint;
}) {
  return launchParts({
    minUtxoLovelace: p.lovelace ?? SETTINGS_UTXO_LOVELACE,
    script: p.script,
    seedUtxo: p.seedUtxo,
    datum: encodeSettingsDatum({ current: p.settings, next: null, nextApply: null }),
    applyAuth: p.applyAuth,
    networkId: p.networkId,
  });
}

/** Stage `proposed`; it takes effect only after `applyDelay`, via apply. */
export function proposeProtocolSettingsParts(p: {
  script: PlutusScript;
  settingsUtxo: UTxO;
  networkId: 0 | 1;
  proposed: ProtocolSettings;
  validFrom: number;
  proposeAuth: Credential;
  applyDelay: number;
  ttlMs?: number;
}) {
  return proposeParts({
    script: p.script,
    settingsUtxo: p.settingsUtxo,
    datum: encodeSettingsDatum(readSettingsUtxo(p.settingsUtxo, p.networkId)),
    newValue: protocolSettingsToData(p.proposed),
    validFrom: p.validFrom,
    proposeAuth: p.proposeAuth,
    applyDelay: p.applyDelay,
    ttlMs: p.ttlMs,
  });
}

/** Promote the matured proposal to `current`. */
export function applyProtocolSettingsParts(p: {
  script: PlutusScript;
  settingsUtxo: UTxO;
  networkId: 0 | 1;
  validFrom: number;
  applyAuth: Credential;
}) {
  return applyParts({
    script: p.script,
    settingsUtxo: p.settingsUtxo,
    datum: encodeSettingsDatum(readSettingsUtxo(p.settingsUtxo, p.networkId)),
    validFrom: p.validFrom,
    applyAuth: p.applyAuth,
  });
}

/**
 * The part that reads the Settings UTxO without spending it: every Canvas
 * transaction that checks Protocol settings carries this.
 */
export function settingsReferenceInput(settingsUtxo: UTxO) {
  return referenceInput({ utxo: settingsUtxo });
}
