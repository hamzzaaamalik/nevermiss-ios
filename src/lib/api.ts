// Base URL for the api-server. In dev the Vite proxy in
// `vite.config.ts:65` rewrites `/api` to `http://localhost:8080`, so the
// default keeps local development working untouched. In production
// builds, `VITE_API_BASE` (set in `.env.production`) points at the
// deployed api host (e.g. `https://api.nevermiss.family/api`).
const BASE: string = (import.meta.env.VITE_API_BASE as string | undefined) ?? "/api";

// Bearer token auth — the iOS Capacitor WebView can't reliably keep
// cross-origin cookies (WKWebView ITP blocks them even with
// SameSite=None), so we ALSO send the session id as an Authorization
// header. The server reads either Bearer header OR the cookie, so
// browser flows (where cookies work) are unchanged. localStorage
// inside Capacitor's WebView IS persisted across app launches by iOS.
const SESSION_TOKEN_KEY = "nm_session_token";
let sessionToken: string | null = (() => {
  try { return localStorage.getItem(SESSION_TOKEN_KEY); } catch { return null; }
})();
function setSessionToken(tok: string | null) {
  sessionToken = tok;
  try {
    if (tok) localStorage.setItem(SESSION_TOKEN_KEY, tok);
    else localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch {}
}

// Build 44: the kids' iPad has no grandparent sign-in. A child's PIN
// sign-in hands it a device key, which lets it open the family's bought
// books (sent like a sign-in; a grandparent's own sign-in comes first).
const DEVICE_TOKEN_KEY = "nm_device_token";
let deviceToken: string | null = (() => {
  try { return localStorage.getItem(DEVICE_TOKEN_KEY); } catch { return null; }
})();
function setDeviceToken(tok: string | null) {
  deviceToken = tok;
  try {
    if (tok) localStorage.setItem(DEVICE_TOKEN_KEY, tok);
    else localStorage.removeItem(DEVICE_TOKEN_KEY);
  } catch {}
}

export class ApiError extends Error {
  status: number;
  reason?: string;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    if (body && typeof body === "object" && "reason" in body) {
      this.reason = String((body as { reason: unknown }).reason);
    }
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body) headers["Content-Type"] = "application/json";
  const bearer = sessionToken ?? deviceToken;
  if (bearer) headers["Authorization"] = `Bearer ${bearer}`;

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    credentials: "include",
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: string }).error ?? "Request failed";
    throw new ApiError(message, res.status, data);
  }
  return data as T;
}

// ── Build 53: book reviews ──
export interface BookRating { avg: number; count: number }
export type ReadingMode = "read_to" | "shared" | "self";
export type ReportReason = "privacy" | "abuse" | "spam" | "other";
export interface ReviewOptions { ages: string[]; modes: Array<{ id: ReadingMode; label: string }>; tags: string[]; commentMax: number }
export interface ReviewDraft { stars: number; ageTier?: string | null; readingMode?: ReadingMode | null; tags?: string[]; comment?: string }
export interface PublicReview {
  id: string; stars: number; ageTier: string | null; readingMode: ReadingMode | null; tags: string[];
  /** Shown once an admin approved it. */
  comment: string | null;
  verified: boolean; createdAt: string; updatedAt: string; mine: boolean;
}
export interface MyReview {
  id: string; stars: number; ageTier: string | null; readingMode: ReadingMode | null; tags: string[]; comment: string | null;
  commentStatus: "none" | "pending" | "approved" | "hidden"; status: "published" | "hidden"; createdAt: string; updatedAt: string;
}
export interface BookReviewsData {
  summary: { avg: number | null; count: number; tags: Array<{ tag: string; count: number }>; stars: Array<{ stars: number; count: number }> };
  reviews: PublicReview[];
  mine: MyReview | null;
  canReview: boolean;
  /** Why not: "read_first" (read it together first) or "adult_only" (a child's iPad). */
  reason: "read_first" | "adult_only" | null;
}

export interface SafeUser {
  id: string;
  email: string;
  phone: string | null;
  firstName: string;
  lastName: string;
  role: "nana" | "parent";
  displayName: string | null;
  createdAt: string;
}

export interface Connection {
  id: string;
  nanaId: string | null;
  parentId: string | null;
  status: "pending" | "active";
  inviteToken: string;
  inviteEmail: string | null;
  /** Build 43: the family's look and Library style (older servers send neither). */
  look?: string | null;
  libraryStyle?: string | null;
  /** Build 44: the home's name, for a grandparent with several homes. */
  name?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Child {
  id: string;
  connectionId: string;
  name: string;
  birthday: string | null;
  /** Small square JPEG as a data URL (Build 38), or null. */
  photoUrl?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Shares its PIN with a brother or sister (Build 42; never the PIN). */
  pinShared?: boolean;
}

export interface ReadingSession {
  id: string;
  connectionId: string;
  /** Which sibling this session belongs to. Null only on legacy entries
   *  written before per-child tagging shipped. */
  childId?: string | null;
  bookId: string;
  startPage: number;
  endPage: number;
  sessionDate: string;
}

/** Shape of a book coming from the server catalog. Matches the admin
 *  dashboard's Book shape; a superset of what the client renderer
 *  requires. Missing client-only fields (ageRange / cue / etc.) get
 *  filled in with defaults by the merge helper in App.tsx. */
export interface CatalogBook {
  id: string;
  title: string;
  author: string;
  tagline: string | null;
  emoji: string;
  spineColor: string;
  tags: string[];
  chapters: unknown | null;
  pages: unknown[];
  published: boolean;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
  /** Rick's Build 32 review #A-6: metadata surfaced from AI triage.
   *  ageTier is the suggested reading tier; triageReport carries the
   *  full summary + content flags. Both nullable — manual books skip
   *  triage so these are usually null. */
  ageTier?: string | null;
  subjects?: string[];
  triageReport?: {
    ageTier: string | null;
    summary: string;
    flags: Array<{ type: string; note: string }>;
  } | null;
}

export const api = {
  auth: {
    me: () => req<{ user: SafeUser }>("GET", "/auth/me"),
    /** What the grandchildren call this grandparent ("Papa", "Nana"). */
    setDisplayName: (displayName: string) => req<{ user: SafeUser }>("PATCH", "/auth/me", { displayName }),
    register: async (body: {
      firstName: string;
      lastName: string;
      displayName?: string;
      email: string;
      password: string;
      role: "nana" | "parent";
      phone?: string;
    }) => {
      const res = await req<{ user: SafeUser; sessionToken?: string }>("POST", "/auth/register", body);
      if (res.sessionToken) setSessionToken(res.sessionToken);
      return res;
    },
    login: async (body: { email: string; password: string }) => {
      const res = await req<{ user: SafeUser; sessionToken?: string }>("POST", "/auth/login", body);
      if (res.sessionToken) setSessionToken(res.sessionToken);
      return res;
    },
    logout: async () => {
      const res = await req<{ ok: boolean }>("POST", "/auth/logout");
      setSessionToken(null);
      return res;
    },
  },
  /** Build 44: the Book Store on Nana's iPad (books from NeverMiss authors). */
  store: {
    status: () => req<{ enabled: boolean; currency: string }>("GET", "/store/status"),
    books: () => req<{ enabled: boolean; books: StoreBook[] }>("GET", "/store/books"),
    sample: (bookId: string) => req<{ book: { id: string; title: string; author: string; pages: StorePage[]; sampleOf: string } }>("GET", `/store/books/${encodeURIComponent(bookId)}/sample`),
    checkout: (bookId: string, connectionId: string | null) =>
      req<{ purchaseId: string; url: string }>("POST", "/store/checkout", { bookId, ...(connectionId ? { connectionId } : {}) }),
    purchase: (purchaseId: string) => req<{ id: string; bookId: string; status: string }>("GET", `/store/purchases/${purchaseId}`),
  },
  connections: {
    /** Build 44: `name` names a new home ("Add another home"). */
    invite: (name?: string) => req<{ connection: Connection; inviteToken: string }>("POST", "/connections/invite", name ? { name } : undefined),
    /** Build 44: rename a home. */
    rename: (connectionId: string, name: string) =>
      req<{ connection: Connection }>("PATCH", `/connections/${encodeURIComponent(connectionId)}`, { name }),
    lookup: (token: string) =>
      req<{ valid: boolean; connectionId: string; nanaName: string; needsPin: boolean }>("GET", `/connections/lookup/${token}`),
    list: () => req<{ connections: Array<{ connection: Connection; nana: SafeUser | null; childCount?: number }> }>("GET", "/connections"),
    /** Build 43: the family's colours and Library style (null = the app's default). */
    getLook: (connectionId: string) =>
      req<{ look: string | null; libraryStyle: string | null }>("GET", `/connections/${encodeURIComponent(connectionId)}/look`),
    /** Build 43: Nana changes the family's look; the kids' iPad hears "look_change". */
    setLook: (connectionId: string, body: { look?: string; libraryStyle?: string }) =>
      req<{ look: string | null; libraryStyle: string | null }>("PUT", `/connections/${encodeURIComponent(connectionId)}/look`, body),
    activate: (token: string) => req<{ connection: Connection }>("POST", `/connections/activate/${token}`),
    /** `perryOnline` is real presence: a child's iPad has the session
     *  stream open right now. `perryChildId` is who is logged in there. */
    status: (id: string) => req<{ status: "pending" | "active"; perryOnline?: boolean; perryChildId?: string | null }>("GET", `/connections/${id}/status`),
    /** The next saved visit (both sides accepted a time), if any. */
    nextSession: (id: string, childId?: string | null) =>
      req<{ nextSession: { startsAt: string; childId: string | null } | null }>(
        "GET", `/connections/${id}/next-session${childId ? `?childId=${encodeURIComponent(childId)}` : ""}`,
      ),
    /** Settings > Family > "Make a new code": the old code stops working
     *  for new iPads; iPads already set up keep signing in. */
    newInviteCode: (id: string) =>
      req<{ connection: Connection; inviteToken: string }>("POST", `/connections/${id}/invite-code`),
  },
  children: {
    /** `existing` when the name and PIN matched a grandchild already set
     *  up: the server signs that child in instead of adding a new one. */
    create: (body: { connectionId: string; name: string; birthday: string | null; pin: string; consent?: boolean; inviteCode?: string }) =>
      req<Child & { existing?: boolean }>("POST", "/children", body),
    /** Nana removes a grandchild (and their bookmarks, saved words and log). */
    remove: (childId: string) =>
      req<{ removed: string }>("DELETE", `/children/${childId}`),
    /** Nana-only edits (signed-in account that owns the connection). */
    update: (childId: string, body: { name?: string; pin?: string }) =>
      req<{ child: Child }>("PATCH", `/children/${childId}`, body),
    setPhoto: (childId: string, photo: string) =>
      req<{ child: Child }>("PUT", `/children/${childId}/photo`, { photo }),
    removePhoto: (childId: string) =>
      req<{ child: Child }>("DELETE", `/children/${childId}/photo`),
    /** Build 44: move a grandchild (with their bookmarks and words) to another home. */
    move: (childId: string, connectionId: string) =>
      req<{ child: Child }>("POST", `/children/${childId}/move`, { connectionId }),
    list: (connectionId: string) => req<Child[]>("GET", `/children/${connectionId}`),
    /** With `childId` (the picture the child tapped) the PIN is checked
     *  for that child only. */
    /** `unique`: a PIN only one grandchild has signs that child in even
     *  if another picture (or none) was tapped (Build 42). */
    pinLogin: async (connectionId: string, pin: string, childId?: string | null, unique = false) => {
      const r = await req<{ child: Child; nanaName: string; connectionId: string; deviceToken?: string }>("POST", "/children/pin-login", { connectionId, pin, ...(childId ? { childId } : {}), ...(unique ? { unique: true } : {}) });
      if (r.deviceToken) setDeviceToken(r.deviceToken);
      return r;
    },
  },
  sessions: {
    publishEvent: (connectionId: string, type: string, payload: unknown) =>
      req<{ ok: boolean; subscribers: number }>("POST", `/sessions/${connectionId}/event`, { type, payload }),
    /** `role` + `childId` register presence ("Perry is here" on Nana's Home). */
    streamUrl: (connectionId: string, role?: "nana" | "perry", childId?: string | null) => {
      const qs = new URLSearchParams();
      if (role) qs.set("role", role);
      if (childId) qs.set("childId", childId);
      const tail = qs.toString();
      return `${BASE}/sessions/${connectionId}/stream${tail ? `?${tail}` : ""}`;
    },
    /** Polling fallback for environments that buffer SSE (Cloudflare Quick Tunnels).
     *  `planSig`: the page plan this iPad already has (see planSignature);
     *  the server leaves an unchanged plan out of the reply. */
    getState: (connectionId: string, planSig?: string) =>
      req<{
        mode?: string;
        bookId?: string;
        page?: number;
        scheduleProposal?: { date: string; time: string; proposedBy: "nana" | "perry" };
        scheduleAccepted?: { nana: boolean; perry: boolean };
        goodbyeStartTime?: number;
        /** Nana has let the child hang up (ms timestamp). */
        goodbyeHangupAllowed?: number;
        goodbyePhase?: number;
        readingTheme?: string;
        /** Set by Nana's layout switcher; polled by Perry so layout choice
         *  survives SSE-buffered tunnels. */
        readingLayout?: string;
        /** "single" = one-page-per-tap, "double" = open-book spread.
         *  Nana toggles via the PageModeSwitcher dropdown; Perry mirrors. */
        pageMode?: "single" | "double";
        /** Which side of the current spread is showing in single-page
         *  mode. "L" or "R". Travels with `page` on page_change events
         *  so Perry's view shows the exact page Nana is on. */
        pageSide?: "L" | "R";
        /** Word on `page` the reader is on (pages are cut from measured
         *  text, so a spread can begin partway through a source page). */
        pageOff?: number;
        /** Nana's font cycle (1 / 1.25 / 1.5). */
        fontScale?: number;
        /** Toggle on Nana's icebreaker view for showing Perry's prompts. */
        showChildIcebreakerPrompts?: boolean;
        /** True while a real session is live — set on session_started,
         *  cleared on session_end / session_reset. Gates other state. */
        sessionAlive?: boolean;
        /** Most recent activity ts on the server — used for idle expiry. */
        lastTouched?: number;
        lastReaction?: { emoji: string; from: "nana" | "perry"; ts: number };
        lastPointer?: { x: number; y: number; page: number; ts: number };
        lastWord?: { side: "L" | "R"; index: number; page: number; ts: number };
        /** Word highlighted on both iPads; `cleared` when either side
         *  dismissed it. Cleared server-side on page / book change. */
        selection?: { wid?: string; word?: string; sentence?: string; bookId?: string; by?: "nana" | "perry"; cleared?: boolean; ts: number };
        /** Each iPad's measured reading box, for the shared page plan. */
        layoutProfiles?: Partial<Record<"nana" | "perry", Record<string, unknown> & { ts: number }>>;
        /** Nana's merged page plan both iPads follow. */
        pagePlan?: { bookId: string; key: string; mode: "single" | "double"; starts: number[]; offs?: number[]; splits: number[]; stage?: { w: number; h: number }; ts: number };
        lastSillyFilterNana?: string;
        lastSillyFilterPerry?: string;
        /** `host` identifies who initiated the current round so receivers
         *  can re-derive their own challengeHostRef (Round-N publisher).
         *  `startAt` (server clock) anchors the counting phase across
         *  iPads via the SSE-tracked server-clock offset. `endsAt`
         *  (server clock) anchors the 6-second holding phase so both
         *  iPads schedule their own setTimeout for the result reveal. */
        lastChallenge?: { state: string; round?: string; startAt?: number; startTs?: number; ts: number };
        lastLaughWinner?: { who: "nana" | "perry" | null; round?: string; ts: number };
        /** Set when a chapter-end celebration overlay is active. Cleared on
         *  dismiss. Both iPads show the overlay until the host clears it. */
        lastChapterEnd?: {
          chapterIndex: number;
          chapterTitle: string;
          /** Reflection question — replaces the old recap. */
          chapterQuestion: string;
          /** Next-chapter teaser. Omitted on the last chapter of the book. */
          chapterTeaser?: string;
          /** True when this card sits at the end of the final chapter. */
          isLastChapter: boolean;
          intendedNextPage: number;
          ts: number;
        };
        lastSessionEndTs?: number;
        lastSessionCompleteTs?: number;
        /** Stamped on every schedule_reset event. Polling fallback uses
         *  this so the OTHER side learns about a "Change time" tap even
         *  when the SSE event was buffered by a Cloudflare tunnel. */
        lastScheduleReset?: { by: "nana" | "perry"; ts: number };
        /** Stamped on every book_change OR phase_change carrying a
         *  bookId. Polling fallback uses this to force-sync the
         *  client even when the 1.5s anti-clobber guard on the plain
         *  state.bookId path would skip the apply. Same purpose as
         *  lastScheduleReset for the schedule flow. */
        lastBookChange?: { bookId: string; page?: number; off?: number; ts: number };
        /** Which sibling Nana / Perry's PIN-login currently has active.
         *  Drives the per-child progress + session-log filters. Set
         *  server-side by the `active_child_change` SSE event AND by
         *  `POST /api/children/pin-login`. */
        activeChildId?: string;
        /** Server wall-clock time when this response was sent. Clients
         *  use it to estimate their server-clock offset (NTP-lite) so
         *  server-anchored timestamps (countdown startAt, holding
         *  endsAt) convert accurately to each iPad's local clock. */
        serverTs?: number;
      }>("GET", `/sessions/${connectionId}/state${planSig ? `?plan=${encodeURIComponent(planSig)}` : ""}`),
  },
  video: {
    getCredentials: (connectionId: string, role: "nana" | "perry") =>
      req<{ roomUrl: string; token: string }>(
        "POST",
        `/video/${connectionId}/credentials`,
        { role },
      ),
  },
  progress: {
    /** When `childId` is provided, returns only that sibling's rows.
     *  Omitted = whole connection (parent overview / fallback). */
    all: (connectionId: string, childId?: string) =>
      req<{ progress: Array<{
        id: string;
        connectionId: string;
        /** Which sibling this row belongs to. Null on legacy rows
         *  written before multi-child support landed. */
        childId?: string | null;
        bookId: string;
        currentPage: number;
        /** Word on that page where they stopped (paginated books). */
        currentOff?: number;
        /** 0-based chapter index for chapter books; null for picture books
         *  and flat books that don't use chapters. */
        chapterIndex?: number | null;
        lastReadAt: string;
      }> }>(
        "GET", `/progress/${connectionId}${childId ? `?childId=${encodeURIComponent(childId)}` : ""}`
      ),
  },
  sessionLog: {
    /** Optional `childId` filters the feed to one sibling — used by the
     *  per-child memory view + FamilyStoriesView. */
    list: (connectionId: string, childId?: string) =>
      req<{ sessions: ReadingSession[]; child: Child | null }>(
        "GET",
        `/session-log/${connectionId}${childId ? `?childId=${encodeURIComponent(childId)}` : ""}`,
      ),
    /** Saves a reading session AND updates the per-book progress row
     *  as a side-effect. `chapterIndex` is optional — client computes
     *  it for chapter books, omits for flat books. `childId` is the
     *  active sibling (defaults server-side to state.activeChildId,
     *  then to children[0]). */
    save: (connectionId: string, body: { bookId: string; startPage: number; endPage: number; endOff?: number; chapterIndex?: number; childId?: string }) =>
      req<{ session: ReadingSession }>("POST", `/session-log/${connectionId}`, body),
    /** Delete a single reading-session row. Privacy Policy v3 §8
     *  (user's right to delete specific Memory Vault items). */
    remove: (sessionId: string) =>
      req<{ ok: boolean; sessionId: string }>("DELETE", `/session-log/${sessionId}`),
  },
  /** Rick's Aug 8 feature — words either Nana or Perry save from the
   *  floating action bar during reading, for later review. Per-child
   *  list (server picks the active child if `childId` omitted). Save
   *  is idempotent: re-saving the same word returns the existing row
   *  instead of creating a duplicate. */
  /** Public server-managed book catalog. Populated by admins via
   *  admin.nevermiss.family; the client merges these on top of the
   *  hardcoded booksLibrary (server id wins on conflict). */
  /** Build 53: book reviews (Rick's v1.1). Grown-ups write them, after reading the book together. */
  reviews: {
    options: () => req<ReviewOptions>("GET", "/reviews/options"),
    forBook: (bookId: string) => req<BookReviewsData>("GET", `/books/${encodeURIComponent(bookId)}/reviews`),
    save: (bookId: string, body: ReviewDraft) => req<{ review: MyReview }>("PUT", `/books/${encodeURIComponent(bookId)}/review`, body),
    remove: (bookId: string) => req<{ ok: true; deleted: boolean }>("DELETE", `/books/${encodeURIComponent(bookId)}/review`),
    report: (reviewId: string, reason: ReportReason, note?: string) => req<{ ok: true }>("POST", `/reviews/${encodeURIComponent(reviewId)}/report`, { reason, note }),
  },
  catalog: {
    listBooks: () => req<{ books: CatalogBook[] }>("GET", "/books").then(r => r.books),
    /** Which books families can read and when each last changed (Build 40). */
    /** `cover` (Build 43): the book's small cover picture, when the admin has made one. */
    /** `f` (Build 44): the book's Library filter choices. Older servers send none. */
    /** `rating` (Build 53): average stars and number of published ratings. */
    index: () => req<{ books: Array<{ id: string; updatedAt: string; cover?: string; f?: string[]; rating?: BookRating }> }>("GET", "/books/index").then(r => r.books),
    /** Build 44: the Library filters the admin made (404 on an older server). */
    filters: () => req<unknown>("GET", "/filters"),
    /** Just these books. */
    byIds: (ids: string[]) => req<{ books: CatalogBook[] }>("GET", `/books?ids=${ids.map(encodeURIComponent).join(",")}`).then(r => r.books),
  },

  /** Dictionary lookup — server proxies dictionaryapi.dev with a
   *  30-day cache so we hit each word at most once ever. Used by the
   *  Pronunciation action in the SelectionActionMenu and by Word-Save
   *  enrichment. Never throws — resolves to nulls on any error so the
   *  caller can degrade gracefully to local TTS. */
  dictionary: {
    lookup: (word: string) =>
      req<{ audioUrl: string | null; ipa: string | null; definition: string | null; source: string }>(
        "GET", `/dictionary/${encodeURIComponent(word)}`,
      ),
  },

  /** Rick's Build 32 review #A-2: natural-voice TTS via the server's
   *  /api/tts endpoint (proxied Google Translate). Returns a URL the
   *  browser can drop straight into <audio src>. Server caches per
   *  word so repeat plays are instant. */
  tts: {
    audioUrl: (word: string) => `${BASE}/tts/v2/${encodeURIComponent(word)}.mp3`,
  },

  /** Family search of free classics (Standard Ebooks first, then
   *  Project Gutenberg) for the Request a Book flow. */
  library: {
    search: (q: string, connectionId?: string) =>
      req<{ results: Array<{
        title: string;
        author: string;
        epubUrl: string;
        coverUrl: string | null;
        source: "standard_ebooks" | "gutenberg";
        inCatalogBookId: string | null;
      }> }>(
        "GET",
        `/library/search?q=${encodeURIComponent(q)}${connectionId ? `&connectionId=${encodeURIComponent(connectionId)}` : ""}`,
      ).then(r => r.results),
  },

  /** Hosted single-event .ics (Safari offers "Add to Calendar"). */
  calendar: {
    icsUrl: (startMs: number, endMs: number) => {
      const base = BASE.startsWith("http") ? BASE : `${window.location.origin}${BASE}`;
      return `${base}/calendar/event.ics?start=${startMs}&end=${endMs}`;
    },
  },

  /** Phonics classification — Diane's teacher-approved multi-step
   *  prompts first (source: "diane" with `steps` array), then static
   *  Orton-Gillingham rules, then gpt-4o-mini for the tail. Server
   *  caches every response in the phonics_cache table so each unique
   *  word costs at most one OpenAI call ever. */
  phonics: {
    /** The word's meaning as used in its sentence, for a child (Rick's
     *  Build 39 G1). `definition` is null when none was found. */
    define: (body: { word: string; sentence: string; bookTitle?: string }) =>
      req<{ word: string; definition: string | null; partOfSpeech: string | null; source: string; respelling?: string }>("POST", "/ai/define", body),
    classify: (word: string) =>
      req<{
        rule: string;
        ruleLabel: string;
        nanaCue: string;
        perryHint: string;
        source: string;
        /** Sequential lesson steps: Diane's list, and AI answers (Build 39 F4). */
        steps?: Array<{ code: string; codeLabel: string; target: string; prompt: string }>;
        level?: string;
        syllables?: string;
        /** Dictionary-style respelling, stress in capitals (G2). */
        respelling?: string;
      }>(
        "POST", "/ai/phonics", { word },
      ),
  },

  /** Rick's Sep 25 (C-3): in-app "Send Feedback" channel. Any user
   *  can submit; connection_id + user_id are stamped server-side from
   *  the auth session so Rick can trace which family sent it. */
  feedback: {
    submit: (body: {
      message: string;
      category?: "bug" | "idea" | "praise" | "confusion" | "general";
      subject?: string;
      senderEmail?: string;
      senderRole?: "nana" | "child" | "parent";
      appVersion?: string;
      pageContext?: string;
      connectionId?: string;
      /** Build 38: who / what / where, so a report can be traced without asking. */
      childName?: string;
      bookTitle?: string;
      pageLabel?: string;
    }) =>
      req<{ feedback: { id: string; status: string; createdAt: string } }>(
        "POST", "/feedback", body,
      ),
  },

  /** Book requests — Rick's Sep 2026 family-side "can't find your
   *  book?" flow. Family submits a title (+ optional author + URL);
   *  admin sees the request in the admin dashboard queue; on approval
   *  the requesting family receives an in-app notice via SSE
   *  (book_request_approved). */
  bookRequests: {
    list: (connectionId: string) =>
      req<{ requests: Array<{
        id: string;
        connectionId: string;
        childId: string | null;
        requestedBy: "nana" | "child";
        requestedTitle: string;
        requestedAuthor: string | null;
        sourceUrl: string | null;
        status: "pending" | "approved" | "rejected" | "fulfilled";
        fulfilledBookId: string | null;
        notes: string | null;
        createdAt: string;
        resolvedAt: string | null;
      }> }>("GET", `/sessions/${connectionId}/book-requests`).then(r => r.requests),
    submit: (connectionId: string, body: {
      title: string;
      author?: string;
      sourceUrl?: string;
      /** Where the book was found; standard_ebooks / gutenberg require an
       *  allowlisted EPUB sourceUrl so admin can import it in one click. */
      source?: "standard_ebooks" | "gutenberg" | "manual";
      coverUrl?: string;
      childId?: string;
      requestedBy?: "nana" | "child";
    }) =>
      req<{ request: {
        id: string;
        status: string;
        requestedTitle: string;
      } }>("POST", `/sessions/${connectionId}/book-requests`, body),
    /** Family-scoped approve (Nana taps "Add to Library" — marks the
     *  request status='approved' so admin sees it as green-lit; the
     *  actual book publish still requires admin ingest). */
    approve: (connectionId: string, requestId: string) =>
      req<{ request: {
        id: string;
        status: string;
        requestedTitle: string;
      } }>("POST", `/sessions/${connectionId}/book-requests/${requestId}/approve`),
    /** Family-scoped reject (Nana taps a "not interested" action). */
    reject: (connectionId: string, requestId: string, notes?: string) =>
      req<{ request: {
        id: string;
        status: string;
        requestedTitle: string;
      } }>("POST", `/sessions/${connectionId}/book-requests/${requestId}/reject`, notes ? { notes } : undefined),
  },

  learnedWords: {
    list: (connectionId: string, childId?: string) =>
      req<{ words: Array<{
        id: string;
        connectionId: string;
        childId: string | null;
        word: string;
        sentence: string | null;
        bookId: string | null;
        page: number | null;
        definition: string | null;
        ipa: string | null;
        audioUrl: string | null;
        phonicsRule: string | null;
        phonicsRuleLabel: string | null;
        phonicsCue: string | null;
        createdAt: string;
      }> }>(
        "GET",
        `/learned-words/${connectionId}${childId ? `?childId=${encodeURIComponent(childId)}` : ""}`,
      ),
    save: (connectionId: string, body: {
      word: string;
      sentence?: string;
      bookId?: string;
      page?: number;
      childId?: string;
      /** Rick's Aug 14: enrichment persisted alongside the word. */
      definition?: string;
      ipa?: string;
      audioUrl?: string;
      phonicsRule?: string;
      phonicsRuleLabel?: string;
      phonicsCue?: string;
    }) =>
      req<{ word: {
        id: string;
        connectionId: string;
        childId: string | null;
        word: string;
        sentence: string | null;
        bookId: string | null;
        page: number | null;
        definition: string | null;
        ipa: string | null;
        audioUrl: string | null;
        phonicsRule: string | null;
        phonicsRuleLabel: string | null;
        phonicsCue: string | null;
        createdAt: string;
      }; created: boolean }>("POST", `/learned-words/${connectionId}`, body),
    remove: (wordId: string) =>
      req<{ ok: boolean; wordId: string }>("DELETE", `/learned-words/${wordId}`),
  },

  /** Memory Vault audio recordings. Capture pipeline is still being
   *  built — this client surface is wired now so the policy-required
   *  delete + listing flows work end-to-end the moment recordings start
   *  persisting. */
  recordings: {
    list: (connectionId: string) =>
      req<{ recordings: Array<{
        id: string;
        connectionId: string;
        childId: string | null;
        name: string;
        bookId: string | null;
        durationSec: number | null;
        sizeBytes: number | null;
        s3Key: string | null;
        consentAt: string;
        createdAt: string;
      }> }>("GET", `/recordings/${connectionId}`),
    /** Bilateral-consent flag is required server-side. */
    create: (connectionId: string, body: {
      bilateralConsent: true;
      name: string;
      childId?: string;
      bookId?: string;
      durationSec?: number;
      sizeBytes?: number;
      s3Key?: string;
    }) =>
      req<{ recording: unknown }>("POST", `/recordings/${connectionId}`, body),
    remove: (recordingId: string) =>
      req<{ ok: boolean; recordingId: string }>("DELETE", `/recordings/${recordingId}`),
  },
  /**
   * Privacy-policy-backed account controls. Each method here is the
   * runtime implementation of a commitment in NeverMiss Privacy Policy
   * v3 §8 ("Your Rights and Choices") — Apple App Store Guideline
   * 5.1.1(v) requires that policies don't promise functionality the
   * app doesn't actually deliver.
   */
  account: {
    /** Cascading hard delete of the user, every connection they own,
     *  every child profile on those connections, all session log
     *  entries, all progress rows. Server clears the session cookie
     *  in the same response. Immediate — no grace window. */
    delete: async () => {
      const res = await req<{ ok: boolean; deleted: { userId: string; connections: number } }>("DELETE", "/account");
      // Server-side session row is gone; client-side token must be too.
      setSessionToken(null);
      return res;
    },
    /** Single-blob JSON export of everything we hold on the user.
     *  Caller is responsible for triggering the browser download —
     *  use the dedicated download helper rather than this method
     *  when targeting a real file save. */
    export: () => req<unknown>("GET", "/account/export"),
    /** Drops every child profile + reading session + progress row tied
     *  to connections this user owns, WITHOUT deleting the adult
     *  account itself. Reversible by adding the child back later. */
    withdrawParentalConsent: () => req<{ ok: boolean; childrenRemoved: number; sessionsRemoved: number; progressRemoved: number }>("POST", "/account/withdraw-parental-consent"),
  },
};


/** Build 44: a book in the Book Store. */
export interface StoreBook {
  id: string;
  title: string;
  author: string;
  authorBio: string;
  tagline: string;
  ageTier: string | null;
  priceCents: number;
  /** Free, or this family bought it: it's in their Library. */
  owned: boolean;
  pageCount: number;
  samplePages: number;
  cover: string | null;
  emoji: string;
  spineColor: string;
  /** Build 44: the book's Library filter choices. */
  f?: string[];
}
export interface StorePage {
  imageUrl?: string; leftBody?: string; rightBody?: string; leftChapter?: string;
  rightTitle?: string; rightTitleSub?: string; rightIsTitle?: boolean;
}
