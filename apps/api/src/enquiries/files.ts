/**
 * Attachments on "List your parking" enquiries. The type is decided from the file's own first
 * bytes, never from the name or the browser's claim, so a renamed executable is refused.
 */
export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;

export interface Detected { contentType: string; ext: string }

const starts = (b: Buffer, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Buffer, at: number, s: string) => b.length >= at + s.length && b.toString("latin1", at, at + s.length) === s;

export function detectType(b: Buffer): Detected | null {
  if (ascii(b, 0, "%PDF-")) return { contentType: "application/pdf", ext: "pdf" };
  if (starts(b, [0xff, 0xd8, 0xff])) return { contentType: "image/jpeg", ext: "jpg" };
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { contentType: "image/png", ext: "png" };
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return { contentType: "image/webp", ext: "webp" };
  if (ascii(b, 4, "ftyp")) {
    const brand = b.toString("latin1", 8, 12);
    if (["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"].includes(brand)) return { contentType: "image/heic", ext: "heic" };
  }
  // Word: .docx is a zip holding word/ entries; old .doc is an OLE compound file.
  if (starts(b, [0x50, 0x4b, 0x03, 0x04]) && b.includes(Buffer.from("word/"))) {
    return { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" };
  }
  if (starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return { contentType: "application/msword", ext: "doc" };
  return null;
}

/** A filename safe to store and to offer back in Content-Disposition; the extension follows the real type. */
export function safeFilename(original: string, ext: string, index: number): string {
  const base = (original || "")
    .replace(/\.[^.]*$/, "")
    .normalize("NFKD").replace(/[^\w\s.-]/g, "")
    .replace(/\s+/g, " ").trim().slice(0, 80);
  return `${base || `attachment-${index + 1}`}.${ext}`;
}
