import type { UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { type Canvas, cancelErrors, raisePriceErrors, sharesIn } from "./canvas.js";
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
const sold: Canvas = {
  ...open,
  holdsNft: false,
  datum: { state: "sold", paymentAsset: ADA, fundsLeft: 100n, sharesLeft: 12n },
};

describe("Raise price", () => {
  it("allows the same or a higher price", () => {
    expect(raisePriceErrors(open, 100n)).toEqual([]);
    expect(raisePriceErrors(open, 101n)).toEqual([]);
  });
  it("refuses a lower price", () => {
    expect(raisePriceErrors(open, 99n)).toEqual(["The Asking price can only go up"]);
  });
  it("refuses after a Sale", () => {
    expect(raisePriceErrors(sold, 200n)).toHaveLength(1);
  });
});

describe("Cancel", () => {
  it("allows cancelling with every Share back", () => {
    expect(cancelErrors(open, 12n)).toEqual([]);
  });
  it("says how many Shares are still out", () => {
    expect(cancelErrors(open, 11n)).toEqual([
      "1 Share is still with other holders: every Share must come back first",
    ]);
    expect(cancelErrors(open, 8n)[0]).toMatch(/^4 Shares are/);
  });
  it("refuses after a Sale", () => {
    expect(cancelErrors(sold, 12n)).toHaveLength(1);
  });
  it("counts Shares across UTxOs", () => {
    const utxo = (amount: { unit: string; quantity: string }[]) =>
      ({ output: { amount } }) as unknown as UTxO;
    expect(
      sharesIn(
        [
          utxo([{ unit: "lovelace", quantity: "5" }, { unit: "share", quantity: "8" }]),
          utxo([{ unit: "share", quantity: "4" }, { unit: "other", quantity: "9" }]),
        ],
        "share",
      ),
    ).toBe(12n);
  });
});
