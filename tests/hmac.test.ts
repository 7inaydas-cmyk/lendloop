import { describe, expect, it } from "vitest";
import { constantTimeEqual, signPayload, verifySignature } from "../convex/lib/hmac";

const secret = "test-secret";
const body = JSON.stringify({ hello: "world" });
const now = 1_800_000_000_000;
const ts = String(now / 1000);
const purpose = "reminder-status" as const;
const base = { secret, purpose, body, nowMs: now, toleranceSeconds: 300 };

describe("HMAC signing", () => {
  it("accepts a correct signature", async () => {
    const signature = await signPayload(secret, purpose, ts, body);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(await verifySignature({ ...base, timestamp: ts, signature })).toEqual({ ok: true });
  });

  it("matches a known HMAC-SHA256 vector so n8n can reproduce it", async () => {
    // openssl: printf '1800000000.reminder-status.{"hello":"world"}' | openssl dgst -sha256 -hmac test-secret
    const { createHmac } = await import("node:crypto");
    const expected = createHmac("sha256", secret).update(`${ts}.${purpose}.${body}`).digest("hex");
    expect(await signPayload(secret, purpose, ts, body)).toBe(expected);
  });

  it("rejects a wrong signature, a tampered body and a wrong secret", async () => {
    const signature = await signPayload(secret, purpose, ts, body);
    expect(await verifySignature({ ...base, timestamp: ts, signature: "0".repeat(64) })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifySignature({ ...base, body: body + " ", timestamp: ts, signature })).toEqual({ ok: false, reason: "bad_signature" });
    expect(await verifySignature({ ...base, secret: "other", timestamp: ts, signature })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a signature made for another destination", async () => {
    const signature = await signPayload(secret, "workflow-failure", ts, body);
    expect(await verifySignature({ ...base, timestamp: ts, signature })).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects an expired or future timestamp even with a valid signature", async () => {
    const old = String(now / 1000 - 301);
    const future = String(now / 1000 + 301);
    expect(await verifySignature({ ...base, timestamp: old, signature: await signPayload(secret, purpose, old, body) })).toEqual({ ok: false, reason: "expired" });
    expect(await verifySignature({ ...base, timestamp: future, signature: await signPayload(secret, purpose, future, body) })).toEqual({ ok: false, reason: "expired" });
    const edge = String(now / 1000 - 299);
    expect(await verifySignature({ ...base, timestamp: edge, signature: await signPayload(secret, purpose, edge, body) })).toEqual({ ok: true });
  });

  it("rejects missing parts and malformed timestamps", async () => {
    expect(await verifySignature({ ...base, timestamp: null, signature: "x" })).toEqual({ ok: false, reason: "missing" });
    expect(await verifySignature({ ...base, secret: undefined, timestamp: ts, signature: "x" })).toEqual({ ok: false, reason: "missing" });
    expect(await verifySignature({ ...base, timestamp: "abc", signature: "x" })).toEqual({ ok: false, reason: "bad_timestamp" });
  });

  it("compares strings of different length without throwing", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
  });
});
