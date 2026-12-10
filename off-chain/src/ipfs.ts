// Pinning a seed image or Contribution to IPFS through a configurable pinning
// endpoint. Only the CID goes on chain. No key is built in: the caller passes
// the endpoint and its auth header (from .env.local (repo root; Vite reads env from there), never committed).
//
// Supported endpoints, all "POST a multipart `file`, get the CID back":
//   • Pinata (default): see below.
//   • Blockfrost IPFS (shutting down): https://ipfs.blockfrost.io/api/v0/ipfs/add
//     with header `project_id: ipfs…`. Blockfrost's add doesn't pin, so this
//     also calls …/ipfs/pin/add/{cid}.
//   • Pinata: https://api.pinata.cloud/pinning/pinFileToIPFS with
//     `Authorization: Bearer <JWT>`.
//   • A Kubo node: http://127.0.0.1:5001/api/v0/add?pin=true (no auth).

export const BLOCKFROST_IPFS_ADD = "https://ipfs.blockfrost.io/api/v0/ipfs/add";
/** The default pinning endpoint (Blockfrost is shutting down). */
export const PINATA_PIN_FILE = "https://api.pinata.cloud/pinning/pinFileToIPFS";

export type PinningEndpoint = {
  /** URL that accepts a multipart upload with a `file` field. */
  url: string;
  /** Extra headers, e.g. `{ project_id: "ipfs…" }` or `{ Authorization: "Bearer …" }`. */
  headers?: Record<string, string>;
};

/** The CID in a pinning service's response (Blockfrost, Pinata, Kubo, generic). */
export function cidFromResponse(body: unknown): string {
  const b = body as Record<string, unknown>;
  const cid = b?.ipfs_hash ?? b?.IpfsHash ?? b?.Hash ?? b?.cid;
  if (typeof cid !== "string" || cid === "") throw new Error("The pinning service returned no CID");
  return cid;
}

/**
 * Parse a header line such as `project_id: ipfsAbc` or `Authorization: Bearer x`
 * into a headers object; blank gives none.
 */
export function parseHeader(line: string | undefined): Record<string, string> {
  const text = (line ?? "").trim();
  if (text === "") return {};
  const i = text.indexOf(":");
  if (i <= 0) throw new Error(`Not a header line: "${text}"`);
  return { [text.slice(0, i).trim()]: text.slice(i + 1).trim() };
}

/** Upload `file` and pin it; returns its CID. */
export async function pinFile(
  file: Blob,
  endpoint: PinningEndpoint,
  fetchFn: typeof fetch = fetch,
  fileName = "image",
): Promise<string> {
  const form = new FormData();
  form.append("file", file, fileName);
  const res = await fetchFn(endpoint.url, { method: "POST", headers: endpoint.headers, body: form });
  if (!res.ok) throw new Error(`IPFS upload failed: HTTP ${res.status} ${await res.text()}`);
  const cid = cidFromResponse(await res.json());
  const blockfrost = endpoint.url.match(/^(.*\/ipfs)\/add\/?$/);
  if (blockfrost) {
    const pin = await fetchFn(`${blockfrost[1]}/pin/add/${cid}`, {
      method: "POST",
      headers: endpoint.headers,
    });
    if (!pin.ok) throw new Error(`IPFS pin failed: HTTP ${pin.status} ${await pin.text()}`);
  }
  return cid;
}

/** A gateway URL for a CID; default the public ipfs.io gateway. */
export function ipfsUrl(cid: string, gateway = "https://ipfs.io/ipfs/"): string {
  return `${gateway.replace(/\/?$/, "/")}${cid}`;
}
