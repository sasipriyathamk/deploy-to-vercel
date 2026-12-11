import { z } from "zod";
import { endpoints, endpointId } from "@/app/chankeel/tools/catalog";
import { isSolanaAddress } from "@/lib/logic/address";

const base = "https://madeonsol.com/api/v1";
const headers = { "Cache-Control": "private, no-store" };
const respond = (body: unknown, status = 200) => Response.json(body, { status, headers });
const missingKey = { error: "MadeOnSol API key is not configured on the server." };

/** Server-only MadeOnSol key. A browser Authorization header is never used. */
function madeOnSolKey(): string | null {
  const value = process.env.MADEONSOL_API_KEY?.replace(/^Bearer\s+/i, "").trim() ?? "";
  return value.length >= 8 ? value : null;
}

const inputSchema = z.object({
  endpoint: z.string().max(160),
  params: z.record(z.string().max(2000)).default({}),
  batch: z.array(z.string().min(1).max(44)).max(50).optional(),
});
const pathValue = /^[\w:.@-]{1,150}$/;
const evmAddress = /^0x[a-f0-9]{40}$/i;
const maxBytes = 750_000;

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return respond({ error: "Cross-site requests are disabled." }, 403);
  const key = madeOnSolKey();
  if (!key) return respond(missingKey, 503);

  const raw = await request.text();
  if (raw.length > 18000) return respond({ error: "Request is too large." }, 413);
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return respond({ error: "Invalid request data." }, 400); }
  const result = inputSchema.safeParse(input);
  if (!result.success) return respond({ error: "Invalid request data." }, 400);
  const { endpoint, params, batch } = result.data;
  const operation = endpoints.find((e) => endpointId(e) === endpoint);
  if (!operation) return respond({ error: "Choose an endpoint from the free catalog." }, 400);

  let path = operation.path;
  const query = new URLSearchParams();
  for (const param of operation.params) {
    const value = Object.hasOwn(params, param.name) ? params[param.name]?.trim() : undefined;
    if (!value) {
      if (param.required || param.location === "path") return respond({ error: `Enter ${param.name}.` }, 400);
      continue;
    }
    if (param.location === "path") {
      if (!pathValue.test(value) || value === "." || value === "..") return respond({ error: `Invalid ${param.name}.` }, 400);
      path = path.replace(`{${param.name}}`, encodeURIComponent(value));
    } else query.set(param.name, value);
  }
  if (path.includes("{")) return respond({ error: "A path parameter is missing." }, 400);
  let body: string | undefined;
  if (operation.batch) {
    const { field, max } = operation.batch;
    const validate = field === "addresses" ? (value: string) => evmAddress.test(value) : isSolanaAddress;
    if (!batch?.length || batch.length > max || !batch.every(validate)) return respond({ error: `Enter 1–${max} valid ${field}.` }, 400);
    body = JSON.stringify({ [field]: [...new Set(batch)] });
  }
  const url = `${base}${path}${query.size ? `?${query}` : ""}`;
  try {
    const upstream = await fetch(url, {
      method: operation.method, body, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    });
    const reader = upstream.body?.getReader();
    const decoder = new TextDecoder();
    let length = 0;
    let payload = "";
    if (reader) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > maxBytes) {
          await reader.cancel();
          return respond({ error: "Response exceeded 750 KB. Use a smaller limit or batch.", upstreamStatus: upstream.status }, 413);
        }
        payload += decoder.decode(value, { stream: true });
      }
      payload += decoder.decode();
    }
    const redacted = payload.replaceAll(key, "[redacted]");
    let data: unknown;
    try { data = JSON.parse(redacted); } catch { data = redacted.trim() || null; }
    return respond({ upstreamStatus: upstream.status, retryAfter: upstream.headers.get("retry-after"), data });
  } catch {
    return respond({ error: "MadeOnSol did not return a response. Try again shortly." }, 502);
  }
}
