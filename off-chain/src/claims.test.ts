import { deserializeAddress, serializeData } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type Canvas,
  type OpenCanvasDatum,
  canvasDatumToData,
  canvasPolicyId,
  canvasScript,
  newCanvasDatum,
} from "./canvas.js";
import {
  type ClaimRequestDatum,
  type TxUtxos,
  claimRecordFromTx,
  claimRequestAddress,
  claimRequestHash,
  claimRequestToData,
  decodeClaimRequest,
  nextClaimDatum,
  remixTree,
  requestClaimErrors,
  requestClaimParts,
  requestLovelace,
  treeImages,
} from "./claims.js";
import { hasBundledBlueprint } from "./contract.js";
import { ADA } from "./settings.js";

const claimant = "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t";
const seed = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";
const remix = "bafkreiremixremixremixremixremixremixremixremixremixremix";

const request: ClaimRequestDatum = {
  canvasPolicy: "ca".repeat(28),
  canvasId: "01".repeat(28),
  contribution: remix,
  parent: seed,
  claimant,
};

const open: OpenCanvasDatum = newCanvasDatum(
  { seedImage: seed, paymentAsset: ADA, askingPrice: 100_000_000n, cap: 4 },
  "11".repeat(28),
);

function canvasWith(datum: Canvas["datum"]): Canvas {
  return {
    id: request.canvasId,
    policyId: request.canvasPolicy,
    nftUnit: "",
    stateUnit: "",
    shareUnit: "",
    stateUtxo: {} as Canvas["stateUtxo"],
    datum,
    holdsNft: true,
  };
}

describe("Claim request datum", () => {
  it("round-trips through CBOR", () => {
    const cbor = serializeData(claimRequestToData(request));
    expect(decodeClaimRequest(cbor, 0)).toEqual(request);
  });

  it("refuses another shape", () => {
    expect(() => decodeClaimRequest(serializeData({ alternative: 1, fields: [] }), 0)).toThrow();
  });
});

describe("Claim", () => {
  it("counts the Claim and adds the next Halving allotment", () => {
    const after1 = nextClaimDatum(open); // Creator 8 of 16, next 4
    expect(after1).toMatchObject({ claimsMade: 2, sharesMinted: 12n });
    const after3 = nextClaimDatum(nextClaimDatum(after1));
    expect(after3).toMatchObject({ claimsMade: 4, sharesMinted: 15n });
    expect(() => nextClaimDatum(after3)).toThrow(); // past the cap
  });

  it("checks a request before it is made", () => {
    expect(requestClaimErrors(canvasWith(open), remix, seed)).toEqual([]);
    expect(requestClaimErrors(canvasWith(open), "", seed)).toContain("Upload your Contribution first");
    expect(requestClaimErrors(canvasWith({ ...open, claimsMade: 4, sharesMinted: 15n }), remix, seed)).toContain(
      "Every Claim of this Canvas is taken",
    );
    expect(
      requestClaimErrors(canvasWith({ state: "sold", paymentAsset: ADA, fundsLeft: 1n, sharesLeft: 1n }), remix, seed),
    ).toContain("This Canvas is sold: Claims are closed");
  });
});

describe("Claim history from chain data", () => {
  const stateUnit = request.canvasPolicy + "53746174" + request.canvasId;
  const canvasAddr = "addr_test1wcanvas";
  const requestAddr = "addr_test1wrequest";
  const ref = { id: request.canvasId, policyId: request.canvasPolicy, stateUnit };
  const at = (address: string, datum: unknown, unit?: string) => ({
    address,
    amount: [{ unit: "lovelace", quantity: "3000000" }, ...(unit ? [{ unit, quantity: "1" }] : [])],
    inline_datum: serializeData(datum as never),
  });
  const claimTx = (before: Canvas["datum"], after: Canvas["datum"], req: ClaimRequestDatum = request): TxUtxos => ({
    inputs: [
      at(canvasAddr, canvasDatumToData(before), stateUnit),
      at(requestAddr, claimRequestToData(req)),
      { ...at(canvasAddr, canvasDatumToData(before), stateUnit), reference: true },
    ],
    outputs: [at(canvasAddr, canvasDatumToData(after), stateUnit)],
  });

  it("reads a Claim: index, Shares, Contribution, claimant and approver", () => {
    const record = claimRecordFromTx("ab", claimTx(open, nextClaimDatum(open)), ref, requestAddr, 0);
    expect(record).toEqual({
      txHash: "ab",
      canvasId: request.canvasId,
      claimIndex: 1,
      shares: 4n,
      contribution: remix,
      parent: seed,
      claimant,
      approver: open.creator,
    });
  });

  it("ignores a price raise (claims_made unchanged)", () => {
    const tx = claimTx(open, { ...open, askingPrice: open.askingPrice + 1n });
    expect(claimRecordFromTx("ab", tx, ref, requestAddr, 0)).toBeNull();
  });

  it("ignores a Buy (the state becomes Sold)", () => {
    const tx = claimTx(open, { state: "sold", paymentAsset: ADA, fundsLeft: 99n, sharesLeft: 8n });
    expect(claimRecordFromTx("ab", tx, ref, requestAddr, 0)).toBeNull();
  });

  it("ignores a request for another Canvas", () => {
    const tx = claimTx(open, nextClaimDatum(open), { ...request, canvasId: "02".repeat(28) });
    expect(claimRecordFromTx("ab", tx, ref, requestAddr, 0)).toBeNull();
  });

  it("ignores a transaction without exactly one request", () => {
    const tx = claimTx(open, nextClaimDatum(open));
    tx.inputs = tx.inputs.filter((i) => i.address !== requestAddr);
    expect(claimRecordFromTx("ab", tx, ref, requestAddr, 0)).toBeNull();
  });
});

describe("Remix tree", () => {
  it("hangs each Contribution under its parent, claimed and pending", () => {
    const tree = remixTree(
      seed,
      [{ contribution: "A", parent: seed, claimant, claimIndex: 1, shares: 4n }],
      [
        { contribution: "C", parent: "B", claimant },
        { contribution: "B", parent: "A", claimant },
        { contribution: "D", parent: "nowhere", claimant },
      ],
    );
    expect(tree.status).toBe("seed");
    expect(tree.children.map((n) => n.cid)).toEqual(["A", "D"]);
    const a = tree.children[0];
    expect(a).toMatchObject({ status: "claimed", claimIndex: 1, shares: 4n });
    expect(a.children[0]).toMatchObject({ cid: "B", status: "pending" });
    expect(a.children[0].children[0].cid).toBe("C");
    expect(treeImages(tree)).toEqual([seed, "A", "B", "C", "D"]);
  });

  it("shows a CID once, claimed over pending", () => {
    const tree = remixTree(
      seed,
      [{ contribution: "A", parent: seed, claimant, claimIndex: 1, shares: 4n }],
      [{ contribution: "A", parent: seed, claimant }],
    );
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0].status).toBe("claimed");
  });
});

(hasBundledBlueprint() ? describe : describe.skip)("Scripts", () => {
  it("parameterizes canvas with the claim_request hash", () => {
    expect(claimRequestHash()).toMatch(/^[0-9a-f]{56}$/);
    expect(deserializeAddress(claimRequestAddress(0)).scriptHash).toBe(claimRequestHash());
    expect(canvasPolicyId(canvasScript("aa".repeat(28)))).not.toBe(claimRequestHash());
  });

  it("locks the deposit at the claim_request address", () => {
    const parts = requestClaimParts({
      canvas: { policyId: request.canvasPolicy, id: request.canvasId },
      settings: { claimRequestDeposit: 2_000_000n },
      contribution: remix,
      parent: seed,
      claimant,
      networkId: 0,
    });
    expect(parts).toHaveLength(1);
  });

  it("locks at least the deposit and at least the request's min-UTxO", () => {
    // A request with its datum needs about 1.9-2.1 ADA, depending on the address.
    expect(requestLovelace(request, 1_000_000n, 0)).toBeGreaterThan(1_500_000n);
    expect(requestLovelace(request, 5_000_000n, 0)).toBe(5_000_000n);
  });
});
