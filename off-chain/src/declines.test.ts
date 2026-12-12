import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { describe, expect, it } from "vitest";
import type { ClaimRequestEntry, TxUtxos } from "./claims.js";
import { DECLINE_METADATA_LABEL, declineParts, getDeclinedRequests, parseDecline, requestRef, spentByKey } from "./declines.js";

const CREATOR = "ab".repeat(28);
const OTHER = "cd".repeat(28);
const addr = (key: string) => serializeAddressObj(pubKeyAddress(key, "ef".repeat(28)), 0);
const H1 = "11".repeat(32);
const H2 = "22".repeat(32);
const CANVAS = "aa".repeat(28);

const entry = (txHash: string, outputIndex: number) => ({ utxo: { input: { txHash, outputIndex } } }) as ClaimRequestEntry;
const utxos = (from: string, reference = false): TxUtxos => ({
  inputs: [{ address: addr(from), amount: [], reference }],
  outputs: [],
});
const open = (id: string, creator: string) => ({ id, datum: { state: "open", creator } }) as never;

describe("declines", () => {
  it("names requests by UTxO ref and writes them as [hash, index] pairs", () => {
    expect(requestRef(entry(H1, 3))).toBe(`${H1}#3`);
    const parts = declineParts({ canvas: { id: CANVAS }, creatorKeyHash: CREATOR, requests: [entry(H1, 0), entry(H2, 1)] });
    const text = JSON.stringify(parts, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    expect(text).toContain(String(DECLINE_METADATA_LABEL));
    expect(text).toContain(H2);
  });

  it("parses decline metadata and drops malformed refs", () => {
    expect(parseDecline({ canvas: CANVAS, requests: [[H1, 0], ["nope", 1], [H2, -1], [H2, "2"]] })).toEqual({
      canvasId: CANVAS,
      refs: [`${H1}#0`, `${H2}#2`],
    });
    expect(parseDecline({ canvas: 5 })).toBeNull();
    expect(parseDecline(null)).toBeNull();
  });

  it("counts a key as signer only through a spent (not reference) input", () => {
    expect(spentByKey(utxos(CREATOR), CREATOR)).toBe(true);
    expect(spentByKey(utxos(OTHER), CREATOR)).toBe(false);
    expect(spentByKey(utxos(CREATOR, true), CREATOR)).toBe(false);
  });

  it("keeps only declines paid by the Canvas's own Creator, on Open Canvases", async () => {
    const rows = [
      { tx_hash: "t1", json_metadata: { canvas: CANVAS, requests: [[H1, 0]] } }, // by the Creator
      { tx_hash: "t2", json_metadata: { canvas: CANVAS, requests: [[H2, 0]] } }, // forged by someone else
      { tx_hash: "t3", json_metadata: { canvas: "bb".repeat(28), requests: [[H2, 1]] } }, // unknown Canvas
    ];
    const fetcher = {
      get: async (url: string) => {
        if (url.startsWith("metadata/txs/labels/")) return rows;
        if (url === "txs/t1/utxos") return utxos(CREATOR);
        if (url === "txs/t2/utxos") return utxos(OTHER);
        throw new Error(`unexpected ${url}`);
      },
    } as never;
    expect([...(await getDeclinedRequests(fetcher, [open(CANVAS, CREATOR)]))]).toEqual([`${H1}#0`]);
  });

  it("returns no declines when the provider can't answer", async () => {
    const fetcher = { get: async () => { throw new Error("404"); } } as never;
    expect((await getDeclinedRequests(fetcher, [open(CANVAS, CREATOR)])).size).toBe(0);
  });
});
