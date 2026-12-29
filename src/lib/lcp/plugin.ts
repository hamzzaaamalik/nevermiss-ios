// The LCP test reader's native side (Build 53): native/nevermiss-native/ios/
// Sources/NevermissLCP. In a browser (local testing) a stand-in opens plain
// test EPUBs wrapped in a stand-in licence, so the whole two-iPad flow can be
// tried without an iPad. Only EDRLab's test books open on a real iPad.
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type LcpFailReason =
  | "passphrase" | "revoked" | "expired" | "returned" | "cancelled" | "network"
  | "not_license" | "not_epub" | "integrity" | "missing" | "damaged" | "storage" | "other";

export interface LcpBookInfo { id: string; title: string; author: string; addedAt: string }

export type LcpAddResult =
  | { ok: true; book: LcpBookInfo }
  | { ok: false; reason: LcpFailReason; message?: string; date?: string };

export type LcpOpenResult =
  | { ok: true; id: string; title: string; author: string; entries: string[]; rightsEnd?: string }
  | { ok: false; reason: LcpFailReason; hint?: string; wrong?: boolean; date?: string; notYet?: boolean; message?: string };

export interface NeverMissLcpPlugin {
  info(): Promise<{ available: boolean; library: "test" | "standin" }>;
  list(): Promise<{ books: LcpBookInfo[] }>;
  /** Files opens; the chosen licence's book downloads ("lcpProgress" events). */
  addLicense(): Promise<LcpAddResult>;
  openBook(o: { id: string; passphrase?: string }): Promise<LcpOpenResult>;
  readFile(o: { id: string; path: string; as: "text" | "base64" }): Promise<{ found: boolean; text?: string; base64?: string; message?: string }>;
  closeBook(o: { id?: string }): Promise<void>;
  removeBook(o: { id: string }): Promise<void>;
  addListener(event: "lcpProgress", cb: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}

export const NeverMissLCP = registerPlugin<NeverMissLcpPlugin>("NeverMissLCP", {
  web: () => import("./standIn").then(m => new m.LcpStandIn()),
});

let availability: Promise<"test" | "standin" | null> | null = null;
/** Which LCP library this build has, or null (an older build without it). */
export function lcpLibrary(): Promise<"test" | "standin" | null> {
  if (!availability) {
    availability = NeverMissLCP.info()
      .then(r => (r.available ? r.library : null))
      .catch(() => null);
  }
  return availability;
}
