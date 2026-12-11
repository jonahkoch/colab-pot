// Declining a Claim request without touching the contracts.
//
// The Creator records "I decline these requests" in the metadata of a tiny
// transaction paid from their own key. The deposit never moves: only the
// claimant can withdraw it, and the Creator can still approve later (a
// decline is a label, not a lock). Anyone reading the chain sees the same
// declines, so both wallets see accurate state on every device.
//
// A decline counts only if the transaction spends an input from the Canvas
// Creator's payment key, which needs the Creator's signature, so nobody
// else can decline on their behalf.

import { type IFetcher, deserializeAddress, guard, metadata } from "@meshsdk/core";
import type { Canvas } from "./canvas.js";
import type { ClaimRequestEntry, TxUtxos } from "./claims.js";

/** Transaction metadata label of a Creator's decline. */
export const DECLINE_METADATA_LABEL = 6701;

/** A request's identity: its UTxO reference, `txHash#index`. */
export const requestRef = (r: Pick<ClaimRequestEntry, "utxo">) => `${r.utxo.input.txHash}#${r.utxo.input.outputIndex}`;

/** Transaction parts for the Creator declining some of a Canvas's Claim requests. */
export function declineParts(p: { canvas: Pick<Canvas, "id">; creatorKeyHash: string; requests: ClaimRequestEntry[] }) {
  return [
    guard.pubKey({ keyHash: p.creatorKeyHash }),
    metadata({
      metadataLabel: DECLINE_METADATA_LABEL,
      value: {
        canvas: p.canvas.id,
        // [txHash, index] pairs: a 64-char hash is the metadata string limit.
        requests: p.requests.map((r) => [r.utxo.input.txHash, r.utxo.input.outputIndex]),
      },
    }),
  ];
}

type DeclineRow = { tx_hash: string; json_metadata: unknown };
type RestFetcher = IFetcher & { get(url: string): Promise<unknown> };

/** The (canvasId, refs) a decline's metadata names, or null if malformed. */
export function parseDecline(json: unknown): { canvasId: string; refs: string[] } | null {
  if (!json || typeof json !== "object") return null;
  const { canvas, requests } = json as { canvas?: unknown; requests?: unknown };
  if (typeof canvas !== "string" || !Array.isArray(requests)) return null;
  const refs: string[] = [];
  for (const r of requests) {
    if (!Array.isArray(r) || typeof r[0] !== "string" || !/^[0-9a-f]{64}$/.test(r[0])) continue;
    const index = Number(r[1]);
    if (Number.isInteger(index) && index >= 0) refs.push(`${r[0]}#${index}`);
  }
  return { canvasId: canvas, refs };
}

/** True if the transaction spent an input locked by this payment key hash (so that key signed it). */
export function spentByKey(utxos: TxUtxos, keyHash: string): boolean {
  // Reference inputs need no signature, so they don't count.
  return utxos.inputs.some((i) => {
    if (i.reference) return false;
    try {
      return deserializeAddress(i.address).pubKeyHash === keyHash;
    } catch {
      return false;
    }
  });
}

/**
 * The refs of every Claim request its Canvas's Creator has declined, from the
 * latest decline transactions. Only Open Canvases matter: a sold or cancelled
 * Canvas's requests are closed anyway. Returns an empty set when the provider
 * can't answer (Koios), so the site degrades to "no declines".
 */
export async function getDeclinedRequests(
  fetcher: RestFetcher,
  canvases: readonly Pick<Canvas, "id" | "datum">[],
): Promise<Set<string>> {
  const declined = new Set<string>();
  const creators = new Map<string, string>();
  for (const c of canvases) if (c.datum.state === "open") creators.set(c.id, c.datum.creator);
  let rows: DeclineRow[];
  try {
    rows = (await fetcher.get(`metadata/txs/labels/${DECLINE_METADATA_LABEL}?order=desc&count=100`)) as DeclineRow[];
  } catch {
    return declined; // none yet (404) or an unsupported provider
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    const d = parseDecline(row.json_metadata);
    const creator = d && creators.get(d.canvasId);
    if (!d || !creator || d.refs.length === 0) continue;
    try {
      const utxos = (await fetcher.get(`txs/${row.tx_hash}/utxos`)) as TxUtxos;
      if (spentByKey(utxos, creator)) for (const ref of d.refs) declined.add(ref);
    } catch {
      // skip a decline we can't verify
    }
  }
  return declined;
}
