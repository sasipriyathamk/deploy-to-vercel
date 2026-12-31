import { x402Client, x402HTTPClient } from "@x402/core/client";
import { registerExactSvmScheme } from "@x402/svm/exact/client";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { base58 } from "@scure/base";
import { deepnetsUrl, isAllowedQuote, SOLANA_MAINNET } from "./payment";
import type { DeepnetsEndpoint } from "./types";

export function deepnetsEnabled() {
  return process.env.KEEL_DEEPNETS_PAID_ENABLED==="1" && Boolean(process.env.DEEPNETS_X402_PRIVATE_KEY?.trim() && process.env.KEEL_WRITE_PASSCODE?.trim());
}

async function readJson(response: Response): Promise<unknown> {
  // Bound large holder graphs and never store arbitrary HTML error responses.
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty Deepnets response");
  const decoder = new TextDecoder();
  let raw = "", bytes = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > 2_000_000) throw new Error("Deepnets response exceeds storage limit");
      raw += decoder.decode(result.value, { stream: true });
    }
    raw += decoder.decode();
    return JSON.parse(raw);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function fetchDeepnetsPaid(mint: string, endpoint: DeepnetsEndpoint): Promise<unknown> {
  const secret = process.env.DEEPNETS_X402_PRIVATE_KEY?.trim();
  if (!deepnetsEnabled()||!secret) throw new Error("Deepnets paid access disabled");
  const url = deepnetsUrl(mint, endpoint);
  const signal = AbortSignal.timeout(40_000);
  const init: RequestInit = { method: "GET", redirect: "error", cache: "no-store", signal };
  const first = await fetch(url, init);
  if (first.ok) return readJson(first);
  if (first.status !== 402) throw new Error("Deepnets unavailable");
  const header = first.headers.get("PAYMENT-REQUIRED");
  if (!header || header.length > 32768) throw new Error("Invalid payment requirements");
  const requirement = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  if (requirement?.x402Version !== 2 || requirement.resource?.url !== url || !Array.isArray(requirement.accepts)) {
    throw new Error("Unsupported payment challenge");
  }
  const quotes = requirement.accepts.filter(isAllowedQuote);
  if (quotes.length !== 1) throw new Error("No unambiguous $0.01 USDC quote");
  await first.body?.cancel();
  const signer = await createKeyPairSignerFromBytes(base58.decode(secret));
  const feePayer = quotes[0]?.extra?.feePayer;
  if (typeof feePayer !== "string" || feePayer === signer.address) throw new Error("Invalid sponsored fee payer");
  const client = registerExactSvmScheme(new x402Client(), {
    signer, networks: [SOLANA_MAINNET], transactionVersions: [0],
    ...(process.env.DEEPNETS_X402_RPC_URL?.trim() ? { rpcUrl: process.env.DEEPNETS_X402_RPC_URL.trim() } : {}),
  });
  const http = new x402HTTPClient(client);
  const payment = await http.createPaymentPayload({ ...requirement, accepts: quotes });
  const headers = http.encodePaymentSignatureHeader(payment);
  // Deepnets documents X-PAYMENT; v2 standard calls it PAYMENT-SIGNATURE.
  // Both carry the same signed payload, in exactly one HTTP request.
  const encoded = Object.values(headers)[0];
  if (!encoded) throw new Error("Missing payment signature");
  const paid = await fetch(url, { ...init, headers: { ...headers, "X-PAYMENT": encoded } });
  if (!paid.ok) throw new Error("Deepnets paid response failed");
  return readJson(paid);
}
