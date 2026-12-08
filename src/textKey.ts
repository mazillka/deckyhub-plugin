// The registry's key for an English text: the first 16 hex digits of the SHA-256 of its
// UTF-8 bytes (text_key() in the registry's scripts/translate.py).
export async function textKey(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 8)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
