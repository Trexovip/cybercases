import { sha256 } from 'js-sha256';
export const randomUUID = () => globalThis.crypto.randomUUID();
export const randomBytes = n => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(n)));
const digester = h => ({ update(x) { h.update(typeof x === 'string' ? x : new Uint8Array(x)); return this; },
  digest(enc) { const b = Buffer.from(h.arrayBuffer()); return enc ? b.toString(enc) : b; } });
export const createHash = () => digester(sha256.create());
export const createHmac = (alg, key) => digester(sha256.hmac.create(key));
export const timingSafeEqual = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
export function createCipheriv() { throw new Error('Not available in the online demo.'); }
export const createDecipheriv = createCipheriv;
export default { randomUUID, randomBytes, createHash, createHmac, timingSafeEqual, createCipheriv, createDecipheriv };
