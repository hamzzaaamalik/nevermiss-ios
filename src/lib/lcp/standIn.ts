// Browser stand-in for the LCP plugin (Build 53), for testing the app flow
// on a computer: two browser "iPads", the passphrase screen, a revoked book.
// It opens only stand-in licences: a licence-shaped .lcpl file that carries a
// plain test EPUB ("nevermiss_standin"). No real locked book opens here.
import { WebPlugin } from "@capacitor/core";
import type { LcpAddResult, LcpBookInfo, LcpOpenResult, NeverMissLcpPlugin } from "./plugin";

interface StandInBook extends LcpBookInfo { passphrase: string; hint: string; epub: string; end?: string | null }
const BOOKS = "nm_lcp_standin_books_v1";
const KNOWN = "nm_lcp_standin_known_v1";
/** Set by a test to play the licence server revoking a book. */
const REVOKED = "nm_lcp_standin_revoked_v1";

const readJson = <T,>(key: string, fallback: T): T => {
  try { return (JSON.parse(localStorage.getItem(key) ?? "") as T) ?? fallback; } catch { return fallback; }
};
const writeJson = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* full */ } };

export class LcpStandIn extends WebPlugin implements NeverMissLcpPlugin {
  private open = new Map<string, ZipReader>();

  async info() { return { available: true, library: "standin" as const }; }

  async list() {
    return { books: readJson<StandInBook[]>(BOOKS, []).map(({ id, title, author, addedAt }) => ({ id, title, author, addedAt })) };
  }

  async addLicense(): Promise<LcpAddResult> {
    const file = await pickFile();
    if (!file) return { ok: false, reason: "cancelled" };
    let lic: { id?: unknown; encryption?: { user_key?: { text_hint?: unknown } }; nevermiss_standin?: { passphrase?: unknown; epub_base64?: unknown; end?: unknown } };
    try { lic = JSON.parse(await file.text()); } catch { return { ok: false, reason: "not_license" }; }
    const s = lic.nevermiss_standin;
    if (typeof lic.id !== "string" || !s || typeof s.epub_base64 !== "string" || typeof s.passphrase !== "string") return { ok: false, reason: "not_license" };
    this.notifyListeners("lcpProgress", { percent: 0.5 });
    const id = lic.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
    let title = file.name.replace(/\.lcpl$/i, ""), author = "";
    try {
      const zip = await ZipReader.from(base64ToBytes(s.epub_base64));
      const meta = await epubTitle(zip);
      if (meta.title) title = meta.title;
      author = meta.author;
    } catch { return { ok: false, reason: "not_epub" }; }
    const book: StandInBook = {
      id, title, author, addedAt: new Date().toISOString(),
      passphrase: s.passphrase, hint: typeof lic.encryption?.user_key?.text_hint === "string" ? lic.encryption.user_key.text_hint : "",
      epub: s.epub_base64, end: typeof s.end === "string" ? s.end : null,
    };
    writeJson(BOOKS, [...readJson<StandInBook[]>(BOOKS, []).filter(b => b.id !== id), book]);
    this.open.delete(id);
    this.notifyListeners("lcpProgress", { percent: 1 });
    return { ok: true, book: { id, title, author, addedAt: book.addedAt } };
  }

  async openBook({ id, passphrase }: { id: string; passphrase?: string }): Promise<LcpOpenResult> {
    const book = readJson<StandInBook[]>(BOOKS, []).find(b => b.id === id);
    if (!book) return { ok: false, reason: "missing" };
    const revokedAt = readJson<Record<string, string>>(REVOKED, {})[id];
    if (revokedAt) { this.open.delete(id); return { ok: false, reason: "revoked", date: revokedAt }; }
    if (book.end && Date.parse(book.end) < Date.now()) return { ok: false, reason: "expired", date: book.end };
    const known = readJson<Record<string, boolean>>(KNOWN, {});
    if (!known[id]) {
      if (!passphrase || passphrase !== book.passphrase) return { ok: false, reason: "passphrase", hint: book.hint, wrong: !!passphrase };
      writeJson(KNOWN, { ...known, [id]: true });
    }
    let zip = this.open.get(id);
    if (!zip) { zip = await ZipReader.from(base64ToBytes(book.epub)); this.open.set(id, zip); }
    const opf = await opfPath(zip);
    const entries = zip.names().filter(n => !/^META-INF\//i.test(n) && n !== opf && n !== "mimetype");
    return { ok: true, id, title: book.title, author: book.author, entries, ...(book.end ? { rightsEnd: book.end } : {}) };
  }

  async readFile({ id, path, as }: { id: string; path: string; as: "text" | "base64" }) {
    const zip = this.open.get(id);
    if (!zip) throw new Error("The book isn't open.");
    const clean = path.replace(/^\/+/, "");
    const bytes = await zip.read(clean) ?? await zip.read(safeDecode(clean));
    if (!bytes) return { found: false };
    return as === "base64" ? { found: true, base64: bytesToBase64(bytes) } : { found: true, text: new TextDecoder().decode(bytes) };
  }

  async closeBook({ id }: { id?: string }) { if (id) this.open.delete(id); else this.open.clear(); }

  async removeBook({ id }: { id: string }) {
    this.open.delete(id);
    writeJson(BOOKS, readJson<StandInBook[]>(BOOKS, []).filter(b => b.id !== id));
    const known = readJson<Record<string, boolean>>(KNOWN, {});
    delete known[id];
    writeJson(KNOWN, known);
  }
}

function pickFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".lcpl,application/vnd.readium.lcp.license.v1.0+json,application/json";
    input.setAttribute("data-testid", "lcp-standin-file");
    input.style.display = "none";
    let done = false;
    const finish = (f: File | null) => { if (done) return; done = true; input.remove(); resolve(f); };
    input.addEventListener("change", () => finish(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function opfPath(zip: ZipReader): Promise<string | null> {
  const c = await zip.read("META-INF/container.xml");
  return c ? /full-path\s*=\s*["']([^"']+)["']/i.exec(new TextDecoder().decode(c))?.[1] ?? null : null;
}
async function epubTitle(zip: ZipReader): Promise<{ title: string; author: string }> {
  const p = await opfPath(zip);
  const opf = p ? await zip.read(p) : null;
  if (!opf) throw new Error("not an EPUB");
  const doc = new DOMParser().parseFromString(new TextDecoder().decode(opf), "application/xml");
  const pick = (name: string) => (doc.getElementsByTagNameNS("http://purl.org/dc/elements/1.1/", name)[0]?.textContent ?? "").trim();
  return { title: pick("title"), author: pick("creator") };
}

/** Just enough of a zip reader for test EPUBs (stored and deflated files). */
class ZipReader {
  private constructor(private bytes: Uint8Array, private entries: Map<string, { offset: number; method: number; size: number }>) {}

  static async from(bytes: Uint8Array): Promise<ZipReader> {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("not a zip");
    const count = v.getUint16(eocd + 10, true);
    let p = v.getUint32(eocd + 16, true);
    const entries = new Map<string, { offset: number; method: number; size: number }>();
    for (let n = 0; n < count; n++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error("bad zip");
      const method = v.getUint16(p + 10, true);
      const size = v.getUint32(p + 20, true);
      const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
      const offset = v.getUint32(p + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
      if (!name.endsWith("/")) entries.set(name, { offset, method, size });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return new ZipReader(bytes, entries);
  }

  names(): string[] { return [...this.entries.keys()]; }

  async read(name: string): Promise<Uint8Array | null> {
    const e = this.entries.get(name) ?? [...this.entries].find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
    if (!e) return null;
    const v = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
    const data = this.bytes.subarray(start, start + e.size);
    if (e.method === 0) return data.slice();
    if (e.method !== 8) return null;
    const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
}
