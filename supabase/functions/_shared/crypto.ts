/**
 * API keys are sealed with AES-256-GCM before they reach the database. The
 * key that seals them lives only in the functions' secrets (CREDENTIALS_KEY),
 * so a copy of the database, or a policy mistake that exposes the table,
 * yields nothing usable. Each sealed key is bound to its owner and provider:
 * a ciphertext moved to another row fails to open.
 *
 * Format: `v1.<iv>.<ciphertext>`, both base64. The version leaves room to
 * rotate CREDENTIALS_KEY later.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

// Return types inferred: newer TypeScript narrows them to what WebCrypto accepts.
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** CREDENTIALS_KEY: 32 random bytes, base64 (`openssl rand -base64 32`). */
export async function sealKeyFrom(base64: string): Promise<CryptoKey> {
  if (!base64) throw new Error("The server isn't set up: the CREDENTIALS_KEY secret is missing.");
  let raw;
  try {
    raw = fromBase64(base64.trim());
  } catch {
    throw new Error("The server isn't set up: CREDENTIALS_KEY isn't valid base64.");
  }
  if (raw.length !== 32) throw new Error("The server isn't set up: CREDENTIALS_KEY must be 32 bytes, base64-encoded.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** What a sealed key is bound to. */
export const sealContext = (userId: string, provider: string) => `credentials:${userId}:${provider}`;

export async function seal(key: CryptoKey, plain: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(context) },
    key,
    encoder.encode(plain),
  );
  return `v1.${toBase64(iv)}.${toBase64(new Uint8Array(sealed))}`;
}

export async function open(key: CryptoKey, sealed: string, context: string): Promise<string> {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data) throw new Error("A stored key is in a format this server can't read.");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv), additionalData: encoder.encode(context) },
    key,
    fromBase64(data),
  );
  return decoder.decode(plain);
}
