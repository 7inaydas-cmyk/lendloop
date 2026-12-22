// HMAC-SHA256 signing shared by every integration point. The signed message is
// `${timestamp}.${purpose}.${body}`: a captured signature cannot be replayed with
// a different body, outside the timestamp window, or at another destination.
// Uses Web Crypto only, so it runs in the Convex runtime, in tests and in Node.

/** One per destination. The n8n Code nodes use the same labels. */
export type Purpose = "request-event" | "overdue-list" | "reminder-status" | "workflow-failure";

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function signPayload(
  secret: string,
  purpose: Purpose,
  timestamp: string,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`${timestamp}.${purpose}.${body}`),
  );
  return toHex(mac);
}

/** Compares two strings without short-circuiting on the first difference. */
export function constantTimeEqual(a: string, b: string): boolean {
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) {
    diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  }
  return diff === 0;
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "missing" | "bad_timestamp" | "expired" | "bad_signature" };

export async function verifySignature(args: {
  secret: string | undefined;
  purpose: Purpose;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  body: string;
  nowMs: number;
  toleranceSeconds: number;
}): Promise<VerifyResult> {
  const { secret, purpose, timestamp, signature, body, nowMs, toleranceSeconds } = args;
  if (!secret || !timestamp || !signature) return { ok: false, reason: "missing" };
  if (!/^\d{9,12}$/.test(timestamp)) return { ok: false, reason: "bad_timestamp" };
  const ageSeconds = Math.abs(nowMs / 1000 - Number(timestamp));
  if (ageSeconds > toleranceSeconds) return { ok: false, reason: "expired" };
  const expected = await signPayload(secret, purpose, timestamp, body);
  return constantTimeEqual(expected, signature.toLowerCase())
    ? { ok: true }
    : { ok: false, reason: "bad_signature" };
}
