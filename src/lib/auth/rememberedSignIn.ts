/**
 * The last grandparent who signed in on this iPad (Rick's Build 51 review:
 * "have the iPad remember the email address"). Only the email and the name
 * the grandchildren use are kept, and only on this iPad. Never a password:
 * that belongs to the iPad's own password manager.
 *
 * Signing out keeps it (that is the point); deleting the account clears it.
 */
const KEY = "nm_last_signin";

export interface RememberedSignIn { email: string; name: string }

export function recallSignIn(): RememberedSignIn | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<RememberedSignIn>;
    if (typeof v.email !== "string" || !v.email.includes("@")) return null;
    return { email: v.email, name: typeof v.name === "string" ? v.name : "" };
  } catch { return null; }
}

export function rememberSignIn(user: { email?: string | null; displayName?: string | null; firstName?: string | null }): void {
  const email = (user.email ?? "").trim();
  if (!email) return;
  try { localStorage.setItem(KEY, JSON.stringify({ email, name: (user.displayName || user.firstName || "").trim() })); } catch {}
}

export function forgetSignIn(): void {
  try { localStorage.removeItem(KEY); } catch {}
}
