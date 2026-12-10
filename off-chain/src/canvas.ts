// coLab Pot Canvas: the off-chain side of on-chain/validators/canvas.ak and
// lib/colab/canvas_rules.ak. One `canvas` script is the minting policy of every
// Canvas token and the spending validator of every state UTxO; a Canvas is
// told apart by its Canvas id, a hash of the seed UTxO its Open spent.
// See spec/canvas.md.
//
// Framework-agnostic (no Node built-ins), so the frontend imports it too.

import {
  type Data,
  type IFetcher,
  type PlutusScript,
  type TxInput,
  type UTxO,
  applyParamsToScript,
  deserializeDatum,
  guard,
  hexToString,
  metadata,
  mint,
  output,
  referenceInput,
  resolveScriptHash,
  serializePlutusScript,
  spend,
  stringToHex,
} from "@meshsdk/core";
import { blake2b } from "blakejs";

import { type Blueprint, bundledBlueprint, findValidator } from "./contract.js";
import { SETTINGS_TOKEN_NAME } from "@contracts-library/meshjs";
import { BPS_DENOMINATOR, type PaymentAsset, type ProtocolSettings } from "./settings.js";

// ------------------------------------------------------------ Asset names

/** Asset-name prefixes, hex: "Cnvs" (Canvas NFT), "Stat" (state token), "Shrs" (Share). */
export const NFT_PREFIX = stringToHex("Cnvs");
export const STATE_PREFIX = stringToHex("Stat");
export const SHARE_PREFIX = stringToHex("Shrs");

/** Lovelace locked in a new state UTxO with the Canvas NFT and state token. */
export const CANVAS_STATE_LOVELACE = 3_000_000n;

/** Contributor cap used when the Creator leaves it open (ADR 0001). */
export const OPEN_CAP = 30;

const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The Canvas id of a seed UTxO: blake2b-224 of the output index as one byte
 * followed by the transaction id (mirrors canvas_rules.canvas_id). Hex, 56 chars.
 */
export function canvasId(seed: Pick<TxInput, "txHash" | "outputIndex">): string {
  if (!Number.isInteger(seed.outputIndex) || seed.outputIndex < 0 || seed.outputIndex > 255)
    throw new Error(`A seed UTxO's output index must be 0..255, got ${seed.outputIndex}`);
  const bytes = new Uint8Array([seed.outputIndex, ...hexToBytes(seed.txHash)]);
  return bytesToHex(blake2b(bytes, undefined, 28));
}

export const nftName = (id: string) => NFT_PREFIX + id;
export const stateName = (id: string) => STATE_PREFIX + id;
export const shareName = (id: string) => SHARE_PREFIX + id;

// ------------------------------------------------------------ Halving schedule

/** Shares a Canvas with Contributor cap `cap` has in all: 2^cap. */
export function totalShares(cap: number): bigint {
  return 1n << BigInt(cap);
}

/** Shares Claim number `claimIndex` takes (0 = the Creator's first Claim). */
export function shareAllotment(cap: number, claimIndex: number): bigint {
  if (!Number.isInteger(claimIndex) || claimIndex < 0 || claimIndex >= cap)
    throw new Error(`Claim ${claimIndex} is outside the cap of ${cap}`);
  return 1n << BigInt(cap - 1 - claimIndex);
}

/**
 * `part / whole` as a percentage, rounded down, trailing zeros trimmed: two
 * decimals for ordinary values (50%, 12.5%, 33.33%) and two significant digits
 * for tiny ones (one Share of 2^30 is 0.000000093%). Exact (bigint arithmetic).
 */
export function formatPercent(part: bigint, whole: bigint): string {
  if (whole <= 0n) throw new Error("whole must be positive");
  if (part === 0n) return "0%";
  let decimals = 2;
  while (decimals < 15 && (part * 100n * 10n ** BigInt(decimals)) / whole < 10n) decimals++;
  const scale = 10n ** BigInt(decimals);
  const scaled = (part * 100n * scale) / whole;
  const int = scaled / scale;
  const frac = (scaled % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac === "" ? `${int}%` : `${int}.${frac}%`;
}

// ------------------------------------------------------------ Payment assets

/** Display name of a Payment asset: ADA (tADA off mainnet) or its asset name. */
export function paymentAssetLabel(asset: PaymentAsset, mainnet = false): string {
  if (asset.policyId === "") return mainnet ? "ADA" : "tADA";
  try {
    return hexToString(asset.assetName);
  } catch {
    return asset.assetName;
  }
}

/** Decimals of a Payment asset: 6 for ADA and for USDCx/USDM. */
export const PAYMENT_ASSET_DECIMALS = 6;

/** "12.5" → 12_500_000n (6 decimals). Throws on a malformed or negative amount. */
export function parseAmount(text: string, decimals = PAYMENT_ASSET_DECIMALS): bigint {
  const m = text.trim().match(/^(\d+)(?:\.(\d*))?$/);
  if (!m) throw new Error(`Not an amount: "${text}"`);
  const frac = (m[2] ?? "").padEnd(decimals, "0");
  if (frac.length > decimals) throw new Error(`At most ${decimals} decimals`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac === "" ? "0" : frac);
}

/** 12_500_000n → "12.5". */
export function formatAmount(amount: bigint, decimals = PAYMENT_ASSET_DECIMALS): string {
  const scale = 10n ** BigInt(decimals);
  const frac = (amount % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac === "" ? `${amount / scale}` : `${amount / scale}.${frac}`;
}

// ------------------------------------------------------------ Datum

export type OpenCanvasDatum = {
  state: "open";
  /** Payment key hash of the Creator. */
  creator: string;
  /** IPFS CID of the seed image. */
  seedImage: string;
  paymentAsset: PaymentAsset;
  askingPrice: bigint;
  cap: number;
  claimsMade: number;
  sharesMinted: bigint;
};

export type SoldCanvasDatum = {
  state: "sold";
  paymentAsset: PaymentAsset;
  fundsLeft: bigint;
  sharesLeft: bigint;
};

export type CanvasDatum = OpenCanvasDatum | SoldCanvasDatum;

const paymentAssetToData = (a: PaymentAsset): Data => ({
  alternative: 0,
  fields: [a.policyId, a.assetName],
});

export function canvasDatumToData(d: CanvasDatum): Data {
  if (d.state === "open")
    return {
      alternative: 0,
      fields: [
        d.creator,
        stringToHex(d.seedImage),
        paymentAssetToData(d.paymentAsset),
        d.askingPrice,
        d.cap,
        d.claimsMade,
        d.sharesMinted,
      ],
    };
  return {
    alternative: 1,
    fields: [paymentAssetToData(d.paymentAsset), d.fundsLeft, d.sharesLeft],
  };
}

type Json = { constructor?: number | bigint; fields?: Json[]; int?: number | bigint; bytes?: string };

function field(j: Json | undefined, kind: "int" | "bytes", what: string) {
  const v = j?.[kind];
  if (v === undefined) throw new Error(`Expected ${kind} for ${what}`);
  return v;
}

function paymentAssetFromJson(j: Json): PaymentAsset {
  return {
    policyId: field(j.fields?.[0], "bytes", "policy_id") as string,
    assetName: field(j.fields?.[1], "bytes", "asset_name") as string,
  };
}

/** Decode a state UTxO's inline datum (CBOR hex). */
export function decodeCanvasDatum(cborHex: string): CanvasDatum {
  const j = deserializeDatum(cborHex) as Json;
  const f = j.fields ?? [];
  const int = (i: number, what: string) => BigInt(field(f[i], "int", what));
  const bytes = (i: number, what: string) => field(f[i], "bytes", what) as string;
  if (Number(j.constructor) === 0 && f.length === 7)
    return {
      state: "open",
      creator: bytes(0, "creator"),
      seedImage: hexToString(bytes(1, "seed_image")),
      paymentAsset: paymentAssetFromJson(f[2]),
      askingPrice: int(3, "asking_price"),
      cap: Number(int(4, "cap")),
      claimsMade: Number(int(5, "claims_made")),
      sharesMinted: int(6, "shares_minted"),
    };
  if (Number(j.constructor) === 1 && f.length === 3)
    return {
      state: "sold",
      paymentAsset: paymentAssetFromJson(f[0]),
      fundsLeft: int(1, "funds_left"),
      sharesLeft: int(2, "shares_left"),
    };
  throw new Error("Not a CanvasDatum");
}

// ------------------------------------------------------------ The script

export const CANVAS_VALIDATOR = "canvas.canvas.mint";
export const CLAIM_REQUEST_VALIDATOR = "claim_request.claim_request.spend";

function needBlueprint(blueprint: Blueprint | null): Blueprint {
  if (blueprint === null)
    throw new Error("No blueprint bundled: run the on-chain `just build` first.");
  return blueprint;
}

/**
 * The `claim_request` script: not parameterized, so one address holds every
 * Canvas's Claim requests.
 */
export function claimRequestScript(blueprint: Blueprint | null = bundledBlueprint): PlutusScript {
  const code = applyParamsToScript(findValidator(needBlueprint(blueprint), CLAIM_REQUEST_VALIDATOR), [], "Mesh");
  return { code, version: "V3" };
}

/**
 * The `canvas` script for a Protocol settings instance (its policy id). Its
 * third parameter is the `claim_request` script's hash, from the same blueprint.
 */
export function canvasScript(
  settingsPolicyId: string,
  blueprint: Blueprint | null = bundledBlueprint,
): PlutusScript {
  const bp = needBlueprint(blueprint);
  const requestHash = resolveScriptHash(claimRequestScript(bp).code, "V3");
  const code = applyParamsToScript(
    findValidator(bp, CANVAS_VALIDATOR),
    [settingsPolicyId, SETTINGS_TOKEN_NAME, requestHash],
    "Mesh",
  );
  return { code, version: "V3" };
}

/** Policy id of every Canvas token (the script hash). */
export const canvasPolicyId = (script: PlutusScript) => resolveScriptHash(script.code, script.version);

/** Address of every Canvas state UTxO: the script, no stake credential. */
export const canvasAddress = (script: PlutusScript, networkId: 0 | 1) =>
  serializePlutusScript(script, undefined, networkId).address;

// ------------------------------------------------------------ Open

export type OpenCanvasInput = {
  /** IPFS CID of the seed image. */
  seedImage: string;
  paymentAsset: PaymentAsset;
  /** In the smallest unit of the Payment asset. */
  askingPrice: bigint;
  /** Contributor cap; `null` means open (30). */
  cap: number | null;
};

/** Why the Protocol settings would refuse this Canvas; empty when allowed. */
export function openCanvasErrors(input: OpenCanvasInput, protocol: ProtocolSettings): string[] {
  const errors: string[] = [];
  const cap = input.cap ?? OPEN_CAP;
  const allowed = protocol.allowedPaymentAssets.some(
    (a) => a.policyId === input.paymentAsset.policyId && a.assetName === input.paymentAsset.assetName,
  );
  if (!allowed) errors.push("This Payment asset isn't allowed");
  if (!Number.isInteger(cap) || cap < 1 || cap > protocol.maxCap)
    errors.push(`The Contributor cap must be 1 to ${protocol.maxCap}`);
  if (input.askingPrice <= 0n) errors.push("The Asking price must be above zero");
  if (input.seedImage.trim() === "") errors.push("Upload a seed image first");
  return errors;
}

/** The `Open` datum a new Canvas starts with. */
export function newCanvasDatum(input: OpenCanvasInput, creator: string): OpenCanvasDatum {
  const cap = input.cap ?? OPEN_CAP;
  return {
    state: "open",
    creator,
    seedImage: input.seedImage,
    paymentAsset: input.paymentAsset,
    askingPrice: input.askingPrice,
    cap,
    claimsMade: 1,
    sharesMinted: shareAllotment(cap, 0),
  };
}

/** Split a string into ≤64-byte chunks (the metadata string limit). */
export function chunks(s: string, size = 64): string | string[] {
  if (s.length <= size) return s;
  const out: string[] = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

const STATE_OUTPUT = "canvas-state";
const SHARES_OUTPUT = "creator-shares";

/**
 * The parts of an Open transaction. Unchecked: pair it with
 * `openCanvasErrors`, or let the validator reject a bad Canvas.
 * - spends `seedUtxo` (output index 0..255);
 * - mints the Canvas NFT, the state token and 2^(cap-1) Shares;
 * - locks the state UTxO (Canvas NFT + state token + datum) at the script;
 * - sends the Shares to `creatorAddress`;
 * - reads the Settings UTxO; the Creator signs; CIP-25 metadata for the NFT.
 */
export function openCanvasParts(p: {
  script: PlutusScript;
  settingsUtxo: UTxO;
  seedUtxo: UTxO;
  /** Payment key hash of the Creator, who signs. */
  creator: string;
  /** Where the Creator's Shares go. */
  creatorAddress: string;
  datum: OpenCanvasDatum;
  networkId: 0 | 1;
}) {
  const policyId = canvasPolicyId(p.script);
  const id = canvasId(p.seedUtxo.input);
  const seedRef: Data = { alternative: 0, fields: [p.seedUtxo.input.txHash, p.seedUtxo.input.outputIndex] };
  return [
    guard.pubKey({ keyHash: p.creator }),
    referenceInput({ utxo: p.settingsUtxo }),
    spend.pubKey({ utxo: p.seedUtxo }),
    mint.plutus({
      script: p.script,
      redeemer: { data: (tx) => ({ alternative: 0, fields: [seedRef, tx.output(STATE_OUTPUT)] }) },
      assets: {
        [nftName(id)]: 1n,
        [stateName(id)]: 1n,
        [shareName(id)]: p.datum.sharesMinted,
      },
    }),
    output({
      label: STATE_OUTPUT,
      address: canvasAddress(p.script, p.networkId),
      value: {
        lovelace: CANVAS_STATE_LOVELACE,
        [policyId + nftName(id)]: 1n,
        [policyId + stateName(id)]: 1n,
      },
      datum: { type: "inline", data: canvasDatumToData(p.datum) },
    }),
    output({
      label: SHARES_OUTPUT,
      address: p.creatorAddress,
      value: { [policyId + shareName(id)]: p.datum.sharesMinted },
    }),
    metadata({
      metadataLabel: 721,
      value: {
        [policyId]: {
          [nftName(id)]: {
            name: `coLab Canvas ${id.slice(0, 8)}`,
            image: chunks(`ipfs://${p.datum.seedImage}`),
            mediaType: "image/*",
            description: "A coLab Pot Canvas. Whoever holds this NFT owns the Canvas.",
          },
        },
        version: 2,
      },
    }),
  ];
}

/** A UTxO that can seed a Canvas (output index 0..255). */
export function pickSeed(utxos: UTxO[]): UTxO {
  const seed = utxos.find((u) => u.input.outputIndex < 256);
  if (!seed) throw new Error("No UTxO in this wallet can seed a Canvas");
  return seed;
}

// ------------------------------------------------------------ Raise price

/** Why the validator would refuse to raise `canvas` to `newPrice`; empty when allowed. */
export function raisePriceErrors(canvas: Canvas, newPrice: bigint): string[] {
  if (canvas.datum.state !== "open") return ["The Asking price can only change before a Sale"];
  if (newPrice < canvas.datum.askingPrice) return ["The Asking price can only go up"];
  return [];
}

/** A UTxO's value as an output value: lovelace plus every token. */
function valueOf(utxo: UTxO): Record<string, bigint> {
  const value: Record<string, bigint> = {};
  for (const { unit, quantity } of utxo.output.amount) value[unit] = BigInt(quantity);
  return value;
}

/**
 * The parts of a Raise price transaction. Unchecked: pair it with
 * `raisePriceErrors`, or let the validator reject a lower price.
 * - spends the state UTxO with `RaisePrice { new_price, state_output }`;
 * - continues it at the script with the same value and the same `Open`
 *   datum except `asking_price = newPrice`;
 * - the Creator signs.
 */
export function raisePriceParts(p: { script: PlutusScript; canvas: Canvas; newPrice: bigint }) {
  const { datum, stateUtxo } = p.canvas;
  if (datum.state !== "open") throw new Error("Only an Open Canvas has an Asking price to raise");
  return [
    guard.pubKey({ keyHash: datum.creator }),
    spend.plutus({
      utxo: stateUtxo,
      script: p.script,
      redeemer: { data: (tx) => ({ alternative: 1 /* CanvasSpend.RaisePrice */, fields: [p.newPrice, tx.output(STATE_OUTPUT)] }) },
    }),
    output({
      label: STATE_OUTPUT,
      address: stateUtxo.output.address,
      value: valueOf(stateUtxo),
      datum: { type: "inline", data: canvasDatumToData({ ...datum, askingPrice: p.newPrice }) },
    }),
  ];
}

// ------------------------------------------------------------ Cancel

/** Shares of `shareUnit` held in `utxos`. */
export function sharesIn(utxos: UTxO[], shareUnit: string): bigint {
  return utxos
    .flatMap((u) => u.output.amount)
    .filter((a) => a.unit === shareUnit)
    .reduce((sum, a) => sum + BigInt(a.quantity), 0n);
}

/**
 * Why the validator would refuse to cancel `canvas` when the Creator holds
 * `sharesHeld` of its Shares; empty when allowed.
 */
export function cancelErrors(canvas: Canvas, sharesHeld: bigint): string[] {
  if (canvas.datum.state !== "open") return ["A Canvas can only be cancelled before a Sale"];
  const out = canvas.datum.sharesMinted - sharesHeld;
  if (out > 0n)
    return [`${out} Share${out === 1n ? " is" : "s are"} still with other holders: every Share must come back first`];
  return [];
}

/**
 * The parts of a Cancel transaction. Unchecked: pair it with `cancelErrors`.
 * - spends the state UTxO with `Cancel` and the Creator's `shareUtxos`;
 * - burns, with `CancelCanvas { canvas_id }`, the Canvas NFT, the state token
 *   and all `shares_minted` Shares;
 * - the Creator signs; the state UTxO's ADA goes back to the Creator as change.
 */
export function cancelParts(p: { script: PlutusScript; canvas: Canvas; shareUtxos: UTxO[] }) {
  const { datum, stateUtxo, id } = p.canvas;
  if (datum.state !== "open") throw new Error("Only an Open Canvas can be cancelled");
  return [
    guard.pubKey({ keyHash: datum.creator }),
    spend.plutus({ utxo: stateUtxo, script: p.script, redeemer: { data: { alternative: 2 /* CanvasSpend.Cancel */, fields: [] } } }),
    ...p.shareUtxos.map((utxo) => spend.pubKey({ utxo })),
    mint.plutus({
      script: p.script,
      redeemer: { data: { alternative: 2 /* CanvasMint.CancelCanvas */, fields: [id] } },
      assets: {
        [nftName(id)]: -1n,
        [stateName(id)]: -1n,
        [shareName(id)]: -datum.sharesMinted,
      },
    }),
  ];
}

// ------------------------------------------------------------ Buy

/** The protocol fee on a Sale at `askingPrice`: `feeBps` basis points, rounded down. */
export function saleFee(askingPrice: bigint, feeBps: number): bigint {
  return (askingPrice * BigInt(feeBps)) / BigInt(BPS_DENOMINATOR);
}

/** What a Sale of `canvas` pays: the fee, and what goes into the Vault. */
export function saleSplit(askingPrice: bigint, feeBps: number) {
  const fee = saleFee(askingPrice, feeBps);
  return { price: askingPrice, fee, vault: askingPrice - fee };
}

/** Asset unit of a Payment asset: "lovelace" for ADA. */
export const paymentUnit = (a: PaymentAsset) => (a.policyId === "" ? "lovelace" : a.policyId + a.assetName);

/** Why the validator would refuse a Buy of `canvas`; empty when allowed. */
export function buyErrors(canvas: Canvas): string[] {
  if (canvas.datum.state !== "open" || !canvas.holdsNft) return ["This Canvas is already sold"];
  return [];
}

/**
 * Lovelace on an ADA fee output: the fee, but at least this much so the output
 * meets the ledger's minimum (a tiny fee is rounded up, paid by the Buyer).
 */
export const FEE_OUTPUT_MIN_LOVELACE = 2_000_000n;

const VAULT_OUTPUT = "canvas-vault";

/**
 * The parts of a Buy transaction (a Buyout when the Buyer is the Creator).
 * Unchecked: pair it with `buyErrors`.
 * - spends the state UTxO with `Buy { vault_output }`;
 * - continues it as the Vault: the state token, the state UTxO's lovelace
 *   and `askingPrice - fee` of the Payment asset, datum `Sold`;
 * - pays the fee to the Protocol settings' fee address, tagged with the
 *   Canvas id (inline datum), when the fee is above zero;
 * - sends the Canvas NFT to `buyerAddress`;
 * - reads the Settings UTxO. No signature is required; the payer pays.
 */
export function buyParts(p: {
  script: PlutusScript;
  canvas: Canvas;
  settingsUtxo: UTxO;
  protocol: ProtocolSettings;
  /** Where the Canvas NFT goes. */
  buyerAddress: string;
}) {
  const { datum, stateUtxo, id, nftUnit, stateUnit } = p.canvas;
  if (datum.state !== "open") throw new Error("Only an Open Canvas can be bought");
  const { fee, vault } = saleSplit(datum.askingPrice, p.protocol.feeBps);
  const unit = paymentUnit(datum.paymentAsset);
  const stateLovelace = BigInt(stateUtxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
  const held = BigInt(stateUtxo.output.amount.find((a) => a.unit === unit)?.quantity ?? "0");
  const vaultValue: Record<string, bigint> =
    unit === "lovelace"
      ? { lovelace: stateLovelace + vault, [stateUnit]: 1n }
      : { lovelace: stateLovelace, [stateUnit]: 1n, [unit]: held + vault };
  const sold: SoldCanvasDatum = {
    state: "sold",
    paymentAsset: datum.paymentAsset,
    fundsLeft: vault,
    sharesLeft: datum.sharesMinted,
  };
  const feeValue: Record<string, bigint> =
    unit === "lovelace" ? { lovelace: fee > FEE_OUTPUT_MIN_LOVELACE ? fee : FEE_OUTPUT_MIN_LOVELACE } : { [unit]: fee };
  return [
    referenceInput({ utxo: p.settingsUtxo }),
    spend.plutus({
      utxo: stateUtxo,
      script: p.script,
      redeemer: { data: (tx) => ({ alternative: 3 /* CanvasSpend.Buy */, fields: [tx.output(VAULT_OUTPUT)] }) },
    }),
    output({
      label: VAULT_OUTPUT,
      address: stateUtxo.output.address,
      value: vaultValue,
      datum: { type: "inline", data: canvasDatumToData(sold) },
    }),
    ...(fee > 0n
      ? [output({ address: p.protocol.feeAddress, value: feeValue, datum: { type: "inline", data: id } })]
      : []),
    output({ address: p.buyerAddress, value: { [nftUnit]: 1n } }),
  ];
}

// ------------------------------------------------------------ Redeem

/**
 * What redeeming `x` of a Vault's `sharesLeft` Shares pays out of its
 * `fundsLeft`: floor(fundsLeft × x ÷ sharesLeft). Redeeming the rest pays all
 * of `fundsLeft` (and the Vault's own lovelace goes to that last holder too).
 */
export function redemptionPayout(fundsLeft: bigint, sharesLeft: bigint, x: bigint): bigint {
  if (sharesLeft <= 0n || x <= 0n || x > sharesLeft) throw new Error("x must be between 1 and sharesLeft");
  return (fundsLeft * x) / sharesLeft;
}

/**
 * Why the validator would refuse to redeem `x` Shares of `canvas` from a
 * holder of `sharesHeld`; empty when allowed.
 */
export function redeemErrors(canvas: Canvas, sharesHeld: bigint, x: bigint): string[] {
  const d = canvas.datum;
  if (d.state !== "sold") return ["Shares can only be redeemed after a Sale"];
  if (x <= 0n) return ["Redeem at least one Share"];
  if (x > sharesHeld) return [`You hold ${sharesHeld} Share${sharesHeld === 1n ? "" : "s"} of this Canvas`];
  if (x > d.sharesLeft) return [`The Vault has ${d.sharesLeft} Share${d.sharesLeft === 1n ? "" : "s"} left to redeem`];
  return [];
}

/**
 * The parts of a Redeem transaction: return `shares` Shares of a Sold
 * `canvas` and take their cut of the Vault. Unchecked: pair it with
 * `redeemErrors`.
 * - spends the Vault with `Redeem { vault_output }` and the holder's
 *   `shareUtxos`;
 * - burns, with `RedeemShares { canvas_id }`, the `shares` Shares, and the
 *   state token too when they are the last;
 * - unless they are the last, continues the Vault with the payout taken out
 *   and the datum `Sold { fundsLeft - payout, sharesLeft - shares }`.
 * The payout (all the Vault holds, on the last Redemption) goes to the payer
 * as change. No signature is required beyond the payer's own.
 */
export function redeemParts(p: { script: PlutusScript; canvas: Canvas; shareUtxos: UTxO[]; shares: bigint }) {
  const { datum, stateUtxo, id, stateUnit } = p.canvas;
  if (datum.state !== "sold") throw new Error("Only a Sold Canvas has a Vault to redeem from");
  const last = p.shares === datum.sharesLeft;
  const payout = redemptionPayout(datum.fundsLeft, datum.sharesLeft, p.shares);
  const unit = paymentUnit(datum.paymentAsset);
  const vaultValue = valueOf(stateUtxo);
  vaultValue[unit] = (vaultValue[unit] ?? 0n) - payout;
  if (vaultValue[unit] === 0n) delete vaultValue[unit];
  const next: SoldCanvasDatum = {
    ...datum,
    fundsLeft: datum.fundsLeft - payout,
    sharesLeft: datum.sharesLeft - p.shares,
  };
  return [
    spend.plutus({
      utxo: stateUtxo,
      script: p.script,
      redeemer: {
        data: last
          ? { alternative: 4 /* CanvasSpend.Redeem */, fields: [0] }
          : (tx) => ({ alternative: 4 /* CanvasSpend.Redeem */, fields: [tx.output(VAULT_OUTPUT)] }),
      },
    }),
    ...p.shareUtxos.map((utxo) => spend.pubKey({ utxo })),
    mint.plutus({
      script: p.script,
      redeemer: { data: { alternative: 3 /* CanvasMint.RedeemShares */, fields: [id] } },
      assets: last ? { [shareName(id)]: -p.shares, [stateName(id)]: -1n } : { [shareName(id)]: -p.shares },
    }),
    ...(last
      ? []
      : [
          output({
            label: VAULT_OUTPUT,
            address: stateUtxo.output.address,
            value: vaultValue,
            datum: { type: "inline", data: canvasDatumToData(next) },
          }),
        ]),
  ];
}

/** Shares a holder has of one Canvas. */
export type Holding = { canvas: Canvas; shares: bigint };

/** The Canvases among `canvases` whose Shares `utxos` hold, with how many. */
export function holdingsIn(canvases: Canvas[], utxos: UTxO[]): Holding[] {
  return canvases
    .map((canvas) => ({ canvas, shares: sharesIn(utxos, canvas.shareUnit) }))
    .filter((h) => h.shares > 0n);
}

/** A holder's UTxOs holding Shares of `canvas`. */
export const shareUtxosOf = (utxos: UTxO[], canvas: Canvas) =>
  utxos.filter((u) => u.output.amount.some((a) => a.unit === canvas.shareUnit));

/** Every Canvas whose Shares `address` holds, read from the chain. */
export async function getHoldings(
  fetcher: IFetcher,
  script: PlutusScript,
  networkId: 0 | 1,
  address: string,
): Promise<Holding[]> {
  const [canvases, utxos] = await Promise.all([
    listCanvases(fetcher, script, networkId),
    fetcher.fetchAddressUTxOs(address),
  ]);
  return holdingsIn(canvases, utxos);
}

// ------------------------------------------------------------ Reading Canvases

export type Canvas = {
  id: string;
  policyId: string;
  /** Asset units (policy id + name). */
  nftUnit: string;
  stateUnit: string;
  shareUnit: string;
  stateUtxo: UTxO;
  datum: CanvasDatum;
  /** Whether the state UTxO still holds the Canvas NFT (false after a Sale). */
  holdsNft: boolean;
};

/** The Canvas a state UTxO holds, or null if it holds no state token. */
export function canvasFromUtxo(utxo: UTxO, policyId: string): Canvas | null {
  const state = utxo.output.amount.find(
    (a) => a.unit.startsWith(policyId + STATE_PREFIX) && a.quantity === "1",
  );
  if (!state || !utxo.output.plutusData) return null;
  const id = state.unit.slice(policyId.length + STATE_PREFIX.length);
  let datum: CanvasDatum;
  try {
    datum = decodeCanvasDatum(utxo.output.plutusData);
  } catch {
    return null;
  }
  const nftUnit = policyId + nftName(id);
  return {
    id,
    policyId,
    nftUnit,
    stateUnit: state.unit,
    shareUnit: policyId + shareName(id),
    stateUtxo: utxo,
    datum,
    holdsNft: utxo.output.amount.some((a) => a.unit === nftUnit && a.quantity === "1"),
  };
}

/** Every Canvas at the script address. */
export async function listCanvases(
  fetcher: IFetcher,
  script: PlutusScript,
  networkId: 0 | 1,
): Promise<Canvas[]> {
  const policyId = canvasPolicyId(script);
  const utxos = await fetcher.fetchAddressUTxOs(canvasAddress(script, networkId));
  return utxos.map((u) => canvasFromUtxo(u, policyId)).filter((c): c is Canvas => c !== null);
}

/** One Canvas by id. */
export async function getCanvas(
  fetcher: IFetcher,
  script: PlutusScript,
  networkId: 0 | 1,
  id: string,
): Promise<Canvas> {
  const found = (await listCanvases(fetcher, script, networkId)).filter((c) => c.id === id);
  if (found.length !== 1) throw new Error(`Expected one Canvas ${id}, found ${found.length}`);
  return found[0];
}

