const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type AdminSession = {
  sub: "admin";
  iat: number;
  exp: number;
  jti: string;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Length-independent constant-time comparison for two byte arrays. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

/** Hash both values first so the comparison does not leak the secret's length. */
export async function constantTimeEqualStrings(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return timingSafeEqual(new Uint8Array(hashA), new Uint8Array(hashB));
}

export async function verifyPassword(password: string, expectedPassword: string): Promise<boolean> {
  if (!password || !expectedPassword) return false;
  return constantTimeEqualStrings(password, expectedPassword);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function createAdminSession(
  secret: string,
  ttlSeconds = 8 * 60 * 60,
  nowMs: number = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  if (!secret) throw new Error("missing_session_secret");
  const now = Math.floor(nowMs / 1000);
  const payload: AdminSession = {
    sub: "admin",
    iat: now,
    exp: now + ttlSeconds,
    jti: crypto.randomUUID(),
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload));
  return {
    token: `${encodedPayload}.${bytesToBase64Url(new Uint8Array(signature))}`,
    expiresAt: payload.exp,
  };
}

export async function verifyAdminSession(
  token: string | null | undefined,
  secret: string,
  nowMs: number = Date.now(),
): Promise<AdminSession | null> {
  if (!token || !secret || token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encodedPayload, encodedSignature] = parts;
  const payloadBytes = base64UrlToBytes(encodedPayload);
  const signatureBytes = base64UrlToBytes(encodedSignature);
  if (!payloadBytes || !signatureBytes) return null;

  try {
    const key = await importHmacKey(secret);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes,
      encoder.encode(encodedPayload),
    );
    if (!valid) return null;

    const parsed: unknown = JSON.parse(decoder.decode(payloadBytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const payload = parsed as Partial<AdminSession>;
    const now = Math.floor(nowMs / 1000);
    if (payload.sub !== "admin") return null;
    if (typeof payload.exp !== "number" || typeof payload.iat !== "number") return null;
    if (payload.exp <= now || payload.iat > now + 60) return null;
    if (typeof payload.jti !== "string" || !payload.jti) return null;
    return payload as AdminSession;
  } catch {
    return null;
  }
}
