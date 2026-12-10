import type { UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { type Canvas, buyErrors, paymentUnit, saleFee, saleSplit } from "./canvas.js";
import { ADA } from "./settings.js";

const open: Canvas = {
  id: "ab".repeat(28),
  policyId: "cd".repeat(28),
  nftUnit: "n",
  stateUnit: "s",
  shareUnit: "share",
  stateUtxo: {} as UTxO,
  holdsNft: true,
  datum: {
    state: "open",
    creator: "11".repeat(28),
    seedImage: "cid",
    paymentAsset: ADA,
    askingPrice: 100n,
    cap: 4,
    claimsMade: 2,
    sharesMinted: 12n,
  },
};

describe("Sale fee", () => {
  it("is 1% at 100 basis points, rounded down", () => {
    expect(saleFee(100_000_000n, 100)).toBe(1_000_000n);
    expect(saleFee(199n, 100)).toBe(1n);
    expect(saleFee(99n, 100)).toBe(0n);
  });
  it("splits the price into fee and Vault", () => {
    expect(saleSplit(300_000_000n, 100)).toEqual({ price: 300_000_000n, fee: 3_000_000n, vault: 297_000_000n });
    expect(saleSplit(300n, 0)).toEqual({ price: 300n, fee: 0n, vault: 300n });
  });
});

describe("Buy", () => {
  it("allows an Open Canvas", () => {
    expect(buyErrors(open)).toEqual([]);
  });
  it("refuses a Sold Canvas", () => {
    const sold: Canvas = {
      ...open,
      holdsNft: false,
      datum: { state: "sold", paymentAsset: ADA, fundsLeft: 99n, sharesLeft: 12n },
    };
    expect(buyErrors(sold)).toEqual(["This Canvas is already sold"]);
  });
  it("names the Payment asset's unit", () => {
    expect(paymentUnit(ADA)).toBe("lovelace");
    expect(paymentUnit({ policyId: "aa", assetName: "bb" })).toBe("aabb");
  });
});
