// Cloudflare production Workers caps a single Web Crypto PBKDF2 call at 100,000.
// Keep the CLI password generators and the server verifier on the same format.
export const PASSWORD_HASH_ITERATIONS = 100_000;

function decode(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64 + '='.repeat((4 - base64.length % 4) % 4)), (character) => character.charCodeAt(0));
}

function parseHash(encoded) {
  try {
    const [algorithm, iterationText, saltText, expectedText, extra] = String(encoded || '').split('$');
    if (algorithm !== 'pbkdf2-sha256' || Number(iterationText) !== PASSWORD_HASH_ITERATIONS || extra !== undefined || !/^[\w-]+$/.test(saltText || '') || !/^[\w-]+$/.test(expectedText || '')) return null;
    const salt = decode(saltText); const expected = decode(expectedText);
    if (expected.length !== 32 || salt.length < 16 || salt.length > 64) return null;
    return { salt, expected };
  } catch { return null; }
}

export function isSupportedPasswordHash(encoded) { return Boolean(parseHash(encoded)); }

export async function verifyPassword(password, encoded) {
  const parsed = parseHash(encoded);
  if (!parsed || typeof password !== 'string') return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: parsed.salt, iterations: PASSWORD_HASH_ITERATIONS }, key, 256));
  let difference = 0;
  for (let index = 0; index < bits.length; index++) difference |= bits[index] ^ parsed.expected[index];
  return difference === 0;
}
