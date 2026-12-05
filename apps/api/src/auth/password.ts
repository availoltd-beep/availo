import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Staff passwords (console and gate). scrypt from Node's own crypto: N=2^15, r=8, p=1, 32-byte
 * key, 16-byte salt, stored as `scrypt$N$r$p$salt$hash`. Drivers never have passwords.
 */
const N = 1 << 15, R = 8, P = 1, KEYLEN = 32;
const scrypt = (pw: string, salt: Buffer, opts: ScryptOptions) =>
  new Promise<Buffer>((res, rej) => scryptCb(pw.normalize("NFKC"), salt, KEYLEN, opts, (e, k) => (e ? rej(e) : res(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

// A hash of nothing in particular, so an unknown username costs the same time as a wrong password.
const DUMMY = "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = (stored ?? DUMMY).split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const key = await scrypt(password, Buffer.from(salt, "base64url"), { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return stored != null && key.length === expected.length && timingSafeEqual(key, expected);
}

const COMMON = new Set(["password", "password1", "password123", "1234567890", "12345678910", "qwertyuiop", "availo", "availoparking", "letmein123", "iloveyou12", "administrator", "welcome123"]);

/** Why a new password is refused, or null if it is acceptable. */
export function passwordProblem(password: string, username?: string | null): string | null {
  if (password.length < 10) return "Use at least 10 characters.";
  if (password.length > 200) return "Use 200 characters or fewer.";
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password) || /^(0123456789|1234567890)+$/.test(password)) return "That password is too easy to guess. Choose another.";
  if (username && lower.includes(username.toLowerCase())) return "Don't include your username in your password.";
  return null;
}

export function normaliseUsername(raw: string): string { return raw.trim().toLowerCase(); }
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/;
