// coLab Pot Claims: a Contributor's Claim request (the `claim_request`
// script), its withdrawal, the Creator's approval (a Claim on the Canvas), and
// reading requests, Claim history and the remix tree back. Mirrors
// on-chain/lib/colab/requests.ak and canvas_rules.validate_claim.
// See spec/canvas.md.
//
// Framework-agnostic (no Node built-ins), so the frontend imports it too.

import { addressToData } from "@contracts-library/meshjs";
import {
  type Data,
  type IFetcher,
  type PlutusScript,
  type UTxO,
  deserializeAddress,
  deserializeDatum,
  getOutputMinLovelace,
  guard,
  hexToString,
  metadata,
  mint,
  output,
  referenceInput,
  resolveScriptHash,
  serializeAddressObj,
  serializePlutusScript,
  spend,
  stringToHex,
} from "@meshsdk/core";

import {
  type Canvas,
  type OpenCanvasDatum,
  canvasDatumToData,
  canvasPolicyId,
  chunks,
  claimRequestScript,
  decodeCanvasDatum,
  shareAllotment,
} from "./canvas.js";
import type { Blueprint } from "./contract.js";
import { bundledBlueprint } from "./contract.js";
import type { ProtocolSettings } from "./settings.js";

/** Transaction metadata label of a Claim's record (Canvas, Contribution, parent, claimant). */
export const CLAIM_METADATA_LABEL = 6700;

// ------------------------------------------------------------ The script

/** Hash of the `claim_request` script (a parameter of `canvas`). */
export const claimRequestHash = (blueprint: Blueprint | null = bundledBlueprint) =>
  resolveScriptHash(claimRequestScript(blueprint).code, "V3");

/** The one address that holds every Claim request. */
export const claimRequestAddress = (networkId: 0 | 1, blueprint: Blueprint | null = bundledBlueprint) =>
  serializePlutusScript(claimRequestScript(blueprint), undefined, networkId).address;

// ------------------------------------------------------------ Datum

export type ClaimRequestDatum = {
  /** The Canvas's policy id (the `canvas` script hash). */
  canvasPolicy: string;
  canvasId: string;
  /** IPFS CID of the Contribution (the remix image). */
  contribution: string;
  /** IPFS CID of the image it remixes. */
  parent: string;
  /** Bech32 address that gets the Shares and the deposit back. */
  claimant: string;
};

export function claimRequestToData(d: ClaimRequestDatum): Data {
  return {
    alternative: 0,
    fields: [d.canvasPolicy, d.canvasId, stringToHex(d.contribution), stringToHex(d.parent), addressToData(d.claimant)],
  };
}

type Json = { constructor?: number | bigint; fields?: Json[]; bytes?: string };

/** Decode a Claim request's inline datum (CBOR hex). */
export function decodeClaimRequest(cborHex: string, networkId: 0 | 1): ClaimRequestDatum {
  const j = deserializeDatum(cborHex) as Json;
  const f = j.fields ?? [];
  if (Number(j.constructor) !== 0 || f.length !== 5) throw new Error("Not a ClaimRequest");
  const bytes = (i: number) => {
    const b = f[i]?.bytes;
    if (b === undefined) throw new Error(`ClaimRequest field ${i} is not bytes`);
    return b;
  };
  return {
    canvasPolicy: bytes(0),
    canvasId: bytes(1),
    contribution: hexToString(bytes(2)),
    parent: hexToString(bytes(3)),
    // Plutus JSON for an Address is exactly Mesh's PubKeyAddress / ScriptAddress.
    claimant: serializeAddressObj(f[4] as never, networkId),
  };
}

// ------------------------------------------------------------ Reading requests

export type ClaimRequestEntry = {
  utxo: UTxO;
  datum: ClaimRequestDatum;
  /** Lovelace the request holds: the deposit. */
  deposit: bigint;
};

/** Every Claim request, or only those for `canvas`. Skips malformed UTxOs. */
export async function listClaimRequests(
  fetcher: IFetcher,
  networkId: 0 | 1,
  canvas?: Pick<Canvas, "policyId" | "id">,
): Promise<ClaimRequestEntry[]> {
  const utxos = await fetcher.fetchAddressUTxOs(claimRequestAddress(networkId));
  const entries: ClaimRequestEntry[] = [];
  for (const utxo of utxos) {
    if (!utxo.output.plutusData) continue;
    let datum: ClaimRequestDatum;
    try {
      datum = decodeClaimRequest(utxo.output.plutusData, networkId);
    } catch {
      continue;
    }
    if (canvas && (datum.canvasPolicy !== canvas.policyId || datum.canvasId !== canvas.id)) continue;
    const deposit = BigInt(utxo.output.amount.find((a) => a.unit === "lovelace")?.quantity ?? "0");
    entries.push({ utxo, datum, deposit });
  }
  return entries;
}

// ------------------------------------------------------------ Request a Claim

/** Why a Claim request for this Canvas can't be made now; empty when it can. */
export function requestClaimErrors(canvas: Canvas, contribution: string, parent: string): string[] {
  const errors: string[] = [];
  if (canvas.datum.state !== "open") errors.push("This Canvas is sold: Claims are closed");
  else if (canvas.datum.claimsMade >= canvas.datum.cap) errors.push("Every Claim of this Canvas is taken");
  if (contribution.trim() === "") errors.push("Upload your Contribution first");
  if (parent.trim() === "") errors.push("Choose the image your Contribution remixes");
  return errors;
}

/**
 * Lovelace a Claim request locks: the Protocol settings' deposit, or the
 * output's minimum (min-UTxO for its datum) when that is higher. The
 * validator checks the request holds at least the deposit, and all of it goes
 * back to the claimant on approval or withdrawal.
 */
export function requestLovelace(datum: ClaimRequestDatum, deposit: bigint, networkId: 0 | 1): bigint {
  const min = getOutputMinLovelace({
    address: claimRequestAddress(networkId),
    amount: [{ unit: "lovelace", quantity: deposit.toString() }],
    datum: { type: "Inline", data: { type: "Mesh", content: claimRequestToData(datum) } },
  });
  return deposit > min ? deposit : min;
}

/**
 * The parts of a Claim request: lock the deposit (see `requestLovelace`) at
 * the `claim_request` script with the request datum. The claimant's wallet pays.
 */
export function requestClaimParts(p: {
  canvas: Pick<Canvas, "policyId" | "id">;
  settings: Pick<ProtocolSettings, "claimRequestDeposit">;
  contribution: string;
  parent: string;
  /** Bech32 address of the claimant, a payment-key address. */
  claimant: string;
  networkId: 0 | 1;
}) {
  if (deserializeAddress(p.claimant).pubKeyHash === "")
    throw new Error("The claimant must be a wallet (payment key) address");
  const datum: ClaimRequestDatum = {
    canvasPolicy: p.canvas.policyId,
    canvasId: p.canvas.id,
    contribution: p.contribution,
    parent: p.parent,
    claimant: p.claimant,
  };
  return [
    output({
      label: "claim-request",
      address: claimRequestAddress(p.networkId),
      value: { lovelace: requestLovelace(datum, p.settings.claimRequestDeposit, p.networkId) },
      datum: { type: "inline", data: claimRequestToData(datum) },
    }),
  ];
}

// ------------------------------------------------------------ Withdraw

const WITHDRAW: Data = { alternative: 0, fields: [] };
const CONSUME: Data = { alternative: 1, fields: [] };

/**
 * The parts of a withdrawal: the claimant signs and spends the request; the
 * deposit comes back as the claimant's change.
 */
export function withdrawRequestParts(p: { request: ClaimRequestEntry }) {
  const keyHash = deserializeAddress(p.request.datum.claimant).pubKeyHash;
  return [
    guard.pubKey({ keyHash }),
    spend.plutus({ utxo: p.request.utxo, script: claimRequestScript(), redeemer: { data: WITHDRAW } }),
  ];
}

// ------------------------------------------------------------ Claim (approve)

/** Why the Creator can't approve this request now; empty when they can. */
export function claimErrors(canvas: Canvas, request: ClaimRequestEntry, settings?: ProtocolSettings): string[] {
  const errors: string[] = [];
  const d = canvas.datum;
  if (d.state !== "open") return ["This Canvas is sold: Claims are closed"];
  if (d.claimsMade >= d.cap) errors.push("Every Claim of this Canvas is taken");
  if (request.datum.canvasPolicy !== canvas.policyId || request.datum.canvasId !== canvas.id)
    errors.push("This request is for another Canvas");
  if (settings && request.deposit < settings.claimRequestDeposit)
    errors.push("This request holds less than the Claim request deposit");
  return errors;
}

/** The state datum after one more Claim. */
export function nextClaimDatum(d: OpenCanvasDatum): OpenCanvasDatum {
  const allotment = shareAllotment(d.cap, d.claimsMade);
  return { ...d, claimsMade: d.claimsMade + 1, sharesMinted: d.sharesMinted + allotment };
}

const CLAIM: Data = { alternative: 0, fields: [] };
const CLAIM_SHARES: Data = { alternative: 1, fields: [] };

/**
 * The parts of a Claim: the Creator approves `request`.
 * - spends the Canvas's state UTxO (`Claim`) and the request (`Consume`);
 * - mints 2^(cap-1-claims_made) Shares (`ClaimShares`);
 * - carries the state UTxO forward with claims_made + 1;
 * - pays the claimant the Shares and the deposit;
 * - reads the Settings UTxO; the Creator signs; records the Claim in metadata.
 */
export function claimParts(p: {
  script: PlutusScript;
  settingsUtxo: UTxO;
  canvas: Canvas;
  request: ClaimRequestEntry;
}) {
  const d = p.canvas.datum;
  if (d.state !== "open") throw new Error("This Canvas is sold: Claims are closed");
  const allotment = shareAllotment(d.cap, d.claimsMade);
  const next = nextClaimDatum(d);
  const policyId = canvasPolicyId(p.script);
  const shareAsset = p.canvas.shareUnit.slice(policyId.length);
  const stateValue: Record<string, bigint> = {};
  for (const a of p.canvas.stateUtxo.output.amount) stateValue[a.unit] = BigInt(a.quantity);
  return [
    guard.pubKey({ keyHash: d.creator }),
    referenceInput({ utxo: p.settingsUtxo }),
    spend.plutus({ utxo: p.canvas.stateUtxo, script: p.script, redeemer: { data: CLAIM } }),
    spend.plutus({ utxo: p.request.utxo, script: claimRequestScript(), redeemer: { data: CONSUME } }),
    mint.plutus({ script: p.script, redeemer: { data: CLAIM_SHARES }, assets: { [shareAsset]: allotment } }),
    output({
      label: "canvas-state",
      address: p.canvas.stateUtxo.output.address,
      value: stateValue,
      datum: { type: "inline", data: canvasDatumToData(next) },
    }),
    output({
      label: "claimant",
      address: p.request.datum.claimant,
      value: { lovelace: p.request.deposit, [p.canvas.shareUnit]: allotment },
    }),
    metadata({
      metadataLabel: CLAIM_METADATA_LABEL,
      value: {
        canvas: p.canvas.id,
        claim: d.claimsMade,
        shares: Number(allotment),
        contribution: chunks(p.request.datum.contribution),
        parent: chunks(p.request.datum.parent),
        claimant: chunks(p.request.datum.claimant),
      },
    }),
  ];
}

// ------------------------------------------------------------ Claim history

export type ClaimRecord = {
  txHash: string;
  canvasId: string;
  /** 1 for the first Claim after the Creator's, and so on. */
  claimIndex: number;
  shares: bigint;
  contribution: string;
  parent: string;
  claimant: string;
  /** Payment key hash that approved the Claim: the Creator (the Claim rule requires its signature). */
  approver: string;
};

/** One input or output of a Blockfrost-style `txs/{hash}/utxos` answer. */
export type TxUtxoEntry = {
  address: string;
  amount: { unit: string; quantity: string }[];
  inline_datum?: string | null;
  collateral?: boolean;
  reference?: boolean;
};
export type TxUtxos = { inputs: TxUtxoEntry[]; outputs: TxUtxoEntry[] };

const holdsUnit = (e: TxUtxoEntry, unit: string) => e.amount.some((a) => a.unit === unit && a.quantity === "1");

function openDatumOf(e: TxUtxoEntry | undefined): OpenCanvasDatum | null {
  if (!e?.inline_datum) return null;
  try {
    const d = decodeCanvasDatum(e.inline_datum);
    return d.state === "open" ? d : null;
  } catch {
    return null;
  }
}

/**
 * The Claim a transaction made on `canvas`, read from its inputs and outputs
 * only (no metadata, which no validator checks), or null if it was not a Claim.
 * A Claim spends the state UTxO (Open, claims_made = n) into one with
 * claims_made = n + 1, and consumes exactly one Claim request for this Canvas.
 */
export function claimRecordFromTx(
  txHash: string,
  utxos: TxUtxos,
  canvas: Pick<Canvas, "id" | "policyId" | "stateUnit">,
  requestAddress: string,
  networkId: 0 | 1,
): ClaimRecord | null {
  const inputs = (utxos.inputs ?? []).filter((i) => !i.collateral && !i.reference);
  const outputs = (utxos.outputs ?? []).filter((o) => !o.collateral);
  const before = openDatumOf(inputs.find((i) => holdsUnit(i, canvas.stateUnit)));
  const after = openDatumOf(outputs.find((o) => holdsUnit(o, canvas.stateUnit)));
  if (!before || !after || after.claimsMade !== before.claimsMade + 1) return null;
  const requests = inputs.filter((i) => i.address === requestAddress);
  if (requests.length !== 1 || !requests[0].inline_datum) return null;
  let request: ClaimRequestDatum;
  try {
    request = decodeClaimRequest(requests[0].inline_datum, networkId);
  } catch {
    return null;
  }
  if (request.canvasPolicy !== canvas.policyId || request.canvasId !== canvas.id) return null;
  return {
    txHash,
    canvasId: canvas.id,
    claimIndex: before.claimsMade,
    shares: after.sharesMinted - before.sharesMinted,
    contribution: request.contribution,
    parent: request.parent,
    claimant: request.claimant,
    approver: before.creator,
  };
}

/** A fetcher that can also call the provider's REST API (Blockfrost and Yaci Store both can). */
type RestFetcher = IFetcher & { get(url: string): Promise<unknown> };

/**
 * The Claims made on a Canvas, oldest first, rebuilt from chain data only:
 * every transaction that moved its state token, read through
 * `claimRecordFromTx`. Returns [] when the provider can't answer.
 */
export async function getClaimHistory(
  fetcher: RestFetcher,
  canvas: Pick<Canvas, "id" | "policyId" | "stateUnit">,
  networkId: 0 | 1,
  requestAddress: string = claimRequestAddress(networkId),
): Promise<ClaimRecord[]> {
  let txs: { tx_hash: string }[];
  try {
    txs = (await fetcher.get(`assets/${canvas.stateUnit}/transactions?order=asc&count=100`)) as { tx_hash: string }[];
  } catch {
    return [];
  }
  const records: ClaimRecord[] = [];
  for (const { tx_hash } of Array.isArray(txs) ? txs : []) {
    let utxos: TxUtxos;
    try {
      utxos = (await fetcher.get(`txs/${tx_hash}/utxos`)) as TxUtxos;
    } catch {
      continue;
    }
    const record = claimRecordFromTx(tx_hash, utxos, canvas, requestAddress, networkId);
    if (record) records.push(record);
  }
  return records.sort((a, b) => a.claimIndex - b.claimIndex);
}

// ------------------------------------------------------------ Remix tree

export type RemixNode = {
  cid: string;
  status: "seed" | "claimed" | "pending";
  /** Claimant's address (claimed or pending), absent for the seed. */
  claimant?: string;
  /** The Claim number, for a claimed Contribution. */
  claimIndex?: number;
  /** Shares the Claim took, for a claimed Contribution. */
  shares?: bigint;
  children: RemixNode[];
};

/**
 * The remix tree of a Canvas: the seed image at the root, each claimed or
 * pending Contribution under its parent image. A Contribution whose parent
 * isn't in the tree hangs under the seed; a CID already in the tree is shown
 * once (claimed wins over pending).
 */
export function remixTree(
  seedImage: string,
  claimed: Pick<ClaimRecord, "contribution" | "parent" | "claimant" | "claimIndex" | "shares">[],
  pending: Pick<ClaimRequestDatum, "contribution" | "parent" | "claimant">[],
): RemixNode {
  const root: RemixNode = { cid: seedImage, status: "seed", children: [] };
  const byCid = new Map<string, RemixNode>([[seedImage, root]]);
  const items = [
    ...[...claimed].sort((a, b) => a.claimIndex - b.claimIndex).map((c) => ({ ...c, status: "claimed" as const })),
    ...pending.map((r) => ({ ...r, status: "pending" as const })),
  ];
  const placed = new Set<number>();
  // Place items whose parent is already in the tree, repeating until no
  // progress, so a remix of a remix lands under it whatever the order.
  let progress = true;
  while (progress) {
    progress = false;
    items.forEach((item, i) => {
      if (placed.has(i) || byCid.has(item.contribution) || !byCid.has(item.parent)) return;
      const node: RemixNode = {
        cid: item.contribution,
        status: item.status,
        claimant: item.claimant,
        ...(item.status === "claimed" ? { claimIndex: item.claimIndex, shares: item.shares } : {}),
        children: [],
      };
      byCid.get(item.parent)!.children.push(node);
      byCid.set(item.contribution, node);
      placed.add(i);
      progress = true;
    });
  }
  items.forEach((item, i) => {
    if (placed.has(i) || byCid.has(item.contribution)) return;
    const node: RemixNode = {
      cid: item.contribution,
      status: item.status,
      claimant: item.claimant,
      ...(item.status === "claimed" ? { claimIndex: item.claimIndex, shares: item.shares } : {}),
      children: [],
    };
    root.children.push(node);
    byCid.set(item.contribution, node);
  });
  return root;
}

/** Every image CID in a remix tree, root first. */
export function treeImages(node: RemixNode): string[] {
  return [node.cid, ...node.children.flatMap(treeImages)];
}
