import { describe, expect, it, vi } from "vitest";

import {
  OPEN_CAP,
  canvasDatumToData,
  canvasId,
  canvasScript,
  decodeCanvasDatum,
  formatAmount,
  formatPercent,
  newCanvasDatum,
  nftName,
  openCanvasErrors,
  parseAmount,
  shareAllotment,
  shareName,
  stateName,
  totalShares,
} from "./canvas.js";
import { hasBundledBlueprint } from "./contract.js";
import { cidFromResponse, parseHeader, pinFile } from "./ipfs.js";
import { ADA, USDCX_PREPROD, defaultProtocolSettings } from "./settings.js";
import { serializeData } from "@meshsdk/core";

const protocol = defaultProtocolSettings({
  network: "devnet",
  feeAddress: "addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",
});
const creator = "11".repeat(28);
const cid = "bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy";

describe("Halving schedule", () => {
  it("has 2^cap Shares and gives the Creator half", () => {
    expect(totalShares(30)).toBe(1_073_741_824n);
    expect(shareAllotment(30, 0) * 2n).toBe(totalShares(30));
    expect(shareAllotment(30, 29)).toBe(1n);
  });

  it("sums to 2^cap - 1 over a full run", () => {
    for (let cap = 1; cap <= 30; cap++) {
      let sum = 0n;
      for (let i = 0; i < cap; i++) sum += shareAllotment(cap, i);
      expect(sum).toBe(totalShares(cap) - 1n);
    }
  });

  it("refuses a Claim past the cap", () => {
    expect(() => shareAllotment(3, 3)).toThrow();
  });
});

describe("formatting", () => {
  it("shows exact percentages", () => {
    expect(formatPercent(1n, 2n)).toBe("50%");
    expect(formatPercent(1n, 8n)).toBe("12.5%");
    expect(formatPercent(1n, 3n)).toBe("33.33%");
    expect(formatPercent(shareAllotment(30, 29), totalShares(30))).toBe("0.000000093%");
    expect(formatPercent(1n, 1000n)).toBe("0.1%");
    expect(formatPercent(0n, 4n)).toBe("0%");
  });

  it("parses and formats amounts with 6 decimals", () => {
    expect(parseAmount("12.5")).toBe(12_500_000n);
    expect(parseAmount("100")).toBe(100_000_000n);
    expect(formatAmount(12_500_000n)).toBe("12.5");
    expect(() => parseAmount("1.1234567")).toThrow();
    expect(() => parseAmount("-1")).toThrow();
  });
});

describe("Canvas id and asset names", () => {
  const seed = { txHash: "01".repeat(32), outputIndex: 3 };

  it("is 28 bytes and fits 32-byte asset names", () => {
    const id = canvasId(seed);
    // Same vector as on-chain canvas_id_matches_off_chain.
    expect(id).toBe("269919c5fd1b17eb6177a1290b4ef49f0d177ef37202bde4276bd780");
    for (const name of [nftName(id), stateName(id), shareName(id)]) expect(name.length).toBe(64);
  });

  it("differs by output index and refuses an index above 255", () => {
    expect(canvasId(seed)).not.toBe(canvasId({ ...seed, outputIndex: 4 }));
    expect(() => canvasId({ ...seed, outputIndex: 256 })).toThrow();
  });
});

describe("Canvas datum", () => {
  it("round-trips an Open datum, cap open = 30", () => {
    const d = newCanvasDatum({ seedImage: cid, paymentAsset: ADA, askingPrice: 100_000_000n, cap: null }, creator);
    expect(d.cap).toBe(OPEN_CAP);
    expect(d.sharesMinted).toBe(536_870_912n);
    expect(decodeCanvasDatum(serializeData(canvasDatumToData(d)))).toEqual(d);
  });

  it("round-trips a Sold datum", () => {
    const d = { state: "sold" as const, paymentAsset: USDCX_PREPROD, fundsLeft: 5n, sharesLeft: 7n };
    expect(decodeCanvasDatum(serializeData(canvasDatumToData(d)))).toEqual(d);
  });
});

describe("openCanvasErrors", () => {
  const input = { seedImage: cid, paymentAsset: ADA, askingPrice: 1n, cap: 5 };

  it("accepts an allowed Canvas", () => {
    expect(openCanvasErrors(input, protocol)).toEqual([]);
  });

  it("refuses a disallowed Payment asset and a cap above the maximum", () => {
    expect(openCanvasErrors({ ...input, paymentAsset: USDCX_PREPROD }, protocol)).toHaveLength(1);
    expect(openCanvasErrors({ ...input, cap: 31 }, protocol)).toHaveLength(1);
    expect(openCanvasErrors({ ...input, askingPrice: 0n, seedImage: "" }, protocol)).toHaveLength(2);
  });
});

describe.runIf(hasBundledBlueprint())("canvas script", () => {
  it("is parameterized by the Settings policy", () => {
    const a = canvasScript("aa".repeat(28));
    const b = canvasScript("bb".repeat(28));
    expect(a.code).not.toBe(b.code);
  });
});

describe("IPFS pinning", () => {
  it("reads the CID from each service's response", () => {
    expect(cidFromResponse({ ipfs_hash: "a" })).toBe("a");
    expect(cidFromResponse({ IpfsHash: "b" })).toBe("b");
    expect(cidFromResponse({ Hash: "c" })).toBe("c");
    expect(() => cidFromResponse({})).toThrow();
  });

  it("parses a header line", () => {
    expect(parseHeader("project_id: ipfsXyz")).toEqual({ project_id: "ipfsXyz" });
    expect(parseHeader("Authorization: Bearer a:b")).toEqual({ Authorization: "Bearer a:b" });
    expect(parseHeader("")).toEqual({});
  });

  it("uploads, then pins on Blockfrost", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ipfs_hash: cid })))
      .mockResolvedValueOnce(new Response("{}"));
    const got = await pinFile(new Blob(["x"]), {
      url: "https://ipfs.blockfrost.io/api/v0/ipfs/add",
      headers: { project_id: "k" },
    }, fetchFn);
    expect(got).toBe(cid);
    expect(fetchFn.mock.calls[1][0]).toBe(`https://ipfs.blockfrost.io/api/v0/ipfs/pin/add/${cid}`);
  });

  it("uploads once elsewhere and surfaces HTTP errors", async () => {
    const ok = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ IpfsHash: cid })));
    expect(await pinFile(new Blob(["x"]), { url: "https://api.pinata.cloud/pinning/pinFileToIPFS" }, ok)).toBe(cid);
    expect(ok).toHaveBeenCalledTimes(1);
    const bad = vi.fn().mockResolvedValueOnce(new Response("nope", { status: 403 }));
    await expect(pinFile(new Blob(["x"]), { url: "https://x/add" }, bad)).rejects.toThrow(/403/);
  });
});
