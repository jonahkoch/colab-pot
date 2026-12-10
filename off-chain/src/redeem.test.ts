import { type UTxO, output } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type Canvas,
  canvasAddress,
  canvasDatumToData,
  canvasPolicyId,
  canvasScript,
  holdingsIn,
  redeemErrors,
  redeemParts,
  redemptionPayout,
  shareName,
  shareUtxosOf,
  stateName,
} from "./canvas.js";
import { ADA } from "./settings.js";

const id = "ab".repeat(28);
const script = canvasScript("aa".repeat(28));
const policyId = canvasPolicyId(script);
const USD = { policyId: "31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66", assetName: "5553444378" };

function vault(paymentAsset = ADA, fundsLeft = 99_000_000n, sharesLeft = 12n): Canvas {
  const stateUnit = policyId + stateName(id);
  const amount =
    paymentAsset === ADA
      ? [{ unit: "lovelace", quantity: String(3_000_000n + fundsLeft) }]
      : [
          { unit: "lovelace", quantity: "3000000" },
          { unit: paymentAsset.policyId + paymentAsset.assetName, quantity: String(fundsLeft) },
        ];
  return {
    id,
    policyId,
    nftUnit: "n",
    stateUnit,
    shareUnit: policyId + shareName(id),
    holdsNft: false,
    stateUtxo: {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: { address: canvasAddress(script, 0), amount: [...amount, { unit: stateUnit, quantity: "1" }] },
    } as UTxO,
    datum: { state: "sold", paymentAsset, fundsLeft, sharesLeft },
  };
}

const utxo = (units: Record<string, string>): UTxO =>
  ({
    input: { txHash: "11".repeat(32), outputIndex: 1 },
    output: { address: "addr_test1q", amount: Object.entries(units).map(([unit, quantity]) => ({ unit, quantity })) },
  }) as UTxO;

describe("Redemption payout", () => {
  it("is pro rata, rounded down", () => {
    expect(redemptionPayout(99_000_000n, 12n, 3n)).toBe(24_750_000n);
    expect(redemptionPayout(100n, 3n, 1n)).toBe(33n);
    expect(redemptionPayout(100n, 3n, 2n)).toBe(66n);
  });
  it("pays everything to the last Shares", () => {
    expect(redemptionPayout(100n, 3n, 3n)).toBe(100n);
  });
  it("pays out exactly the Vault over any run of Redemptions", () => {
    for (const [funds, shares, steps] of [
      [100n, 3n, [1n, 1n, 1n]],
      [99_000_000n, 12n, [5n, 4n, 2n, 1n]],
      [7n, 64n, [1n, 31n, 13n, 19n]],
    ] as const) {
      let fundsLeft: bigint = funds;
      let sharesLeft: bigint = shares;
      let paid = 0n;
      for (const x of steps) {
        const payout = redemptionPayout(fundsLeft, sharesLeft, x);
        paid += payout;
        fundsLeft -= payout;
        sharesLeft -= x;
      }
      expect(sharesLeft).toBe(0n);
      expect(paid).toBe(funds);
    }
  });
  it("refuses a size outside 1..sharesLeft", () => {
    expect(() => redemptionPayout(100n, 3n, 0n)).toThrow();
    expect(() => redemptionPayout(100n, 3n, 4n)).toThrow();
  });
});

describe("Redeem errors", () => {
  it("allows redeeming held Shares from a Vault", () => {
    expect(redeemErrors(vault(), 4n, 4n)).toEqual([]);
  });
  it("refuses before a Sale", () => {
    const open: Canvas = {
      ...vault(),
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
    expect(redeemErrors(open, 4n, 1n)).toEqual(["Shares can only be redeemed after a Sale"]);
  });
  it("refuses nothing, more than held, more than the Vault has", () => {
    expect(redeemErrors(vault(), 4n, 0n)).toEqual(["Redeem at least one Share"]);
    expect(redeemErrors(vault(), 1n, 2n)).toEqual(["You hold 1 Share of this Canvas"]);
    expect(redeemErrors(vault(ADA, 10n, 2n), 5n, 3n)).toEqual(["The Vault has 2 Shares left to redeem"]);
  });
});

describe("Holdings", () => {
  it("lists the Canvases whose Shares a wallet holds", () => {
    const c = vault();
    const other = { ...vault(), id: "ef".repeat(28), shareUnit: "other" };
    const utxos = [utxo({ lovelace: "5", [c.shareUnit]: "3" }), utxo({ [c.shareUnit]: "2" }), utxo({ lovelace: "9" })];
    expect(holdingsIn([c, other], utxos)).toEqual([{ canvas: c, shares: 5n }]);
    expect(shareUtxosOf(utxos, c)).toHaveLength(2);
  });
});

type Part = { kind: string; label?: string; assets?: Record<string, string> };

/** The Vault output the builder should produce, in the parts' own form. */
const vaultOutput = (c: Canvas, value: Record<string, bigint>, fundsLeft: bigint, sharesLeft: bigint) =>
  output({
    label: "canvas-vault",
    address: c.stateUtxo.output.address,
    value,
    datum: {
      type: "inline",
      data: canvasDatumToData({ state: "sold", paymentAsset: c.datum.paymentAsset, fundsLeft, sharesLeft }),
    },
  });

describe("Redeem parts", () => {
  it("burns the Shares and continues the Vault less the payout", () => {
    const c = vault();
    const parts = redeemParts({ script, canvas: c, shareUtxos: [], shares: 3n }) as unknown as Part[];
    expect(parts.find((p) => p.kind === "mint")?.assets).toEqual({ [shareName(id)]: "-3" });
    expect(parts.find((p) => p.kind === "output")).toEqual(
      vaultOutput(c, { lovelace: 3_000_000n + 99_000_000n - 24_750_000n, [c.stateUnit]: 1n }, 74_250_000n, 9n),
    );
  });
  it("takes the stablecoin payout out of a stablecoin Vault", () => {
    const c = vault(USD, 1_000n, 3n);
    const parts = redeemParts({ script, canvas: c, shareUtxos: [], shares: 1n }) as unknown as Part[];
    expect(parts.find((p) => p.kind === "output")).toEqual(
      vaultOutput(c, { lovelace: 3_000_000n, [USD.policyId + USD.assetName]: 667n, [c.stateUnit]: 1n }, 667n, 2n),
    );
  });
  it("closes the Vault on the last Shares: burns the state token, no Vault output", () => {
    const c = vault();
    const parts = redeemParts({ script, canvas: c, shareUtxos: [], shares: 12n }) as unknown as Part[];
    expect(parts.find((p) => p.kind === "mint")?.assets).toEqual({ [shareName(id)]: "-12", [stateName(id)]: "-1" });
    expect(parts.some((p) => p.kind === "output")).toBe(false);
  });
});
