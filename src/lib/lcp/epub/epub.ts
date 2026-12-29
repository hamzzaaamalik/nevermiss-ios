// COPY of admin/src/lib/epub.ts (Dec 29 2026, Build 53), so the iPad turns
// an LCP-locked book into NeverMiss pages on the iPad itself: a locked
// book's text may never pass through our server. Same pages as the admin's
// importer gives. Keep the two in step when the importer changes.
//
// Changes from the admin copy: the zip is a ZipLike (the LCP plugin reads
// each file decrypted, in memory) instead of JSZip, parseEpub takes
// { name, zip } instead of a File, and the types come from ./types.
//
// Browser-side EPUB parser. Uses JSZip to unzip the .epub (which is
// just a zip file), parses the OPF manifest to find the reading
// spine, pulls plain text out of each XHTML chapter, then chunks that
// text into iPad-friendly pages matching the NeverMiss BookPage shape.
//
// No server dependency — everything runs in the admin dashboard tab.
// The admin uploads a file, we parse locally, show a preview, and
// only POST the structured JSON to the existing /api/admin/books
// endpoint. Server never has to know EPUB exists.
//
// Rewritten Aug 14 after Rick reported "pages content empty" — first
// pass used positional regex on OPF `<item>` tags which broke on EPUBs
// that list `href` before `id`, and on paths that needed URL
// decoding. This version uses DOMParser for XML, walks the zip
// case-insensitively, and falls back to enumerating all XHTML files
// in the zip if the spine parse yields nothing.

import { arrangeEnding } from "./bookEnding";
import type { Book, BookPage, ZipEntry, ZipLike } from "./types";

// ~700 characters per two-page spread is Rick's iPad rhythm on the
// existing bundled books. Split roughly in half between left and
// right. Configurable per import if we want to tune later.
const TARGET_CHARS_PER_SPREAD = 700;

export interface ParsedEpub {
  /** Suggested id derived from filename or metadata title. */
  suggestedId: string;
  metadata: {
    title: string;
    author: string;
    language: string;
    /** dc:subject entries ("Animals", "Adventure"): the server ticks the topic filters with the same names. */
    subjects: string[];
    /** dc:description as plain text (kept for library search). */
    description: string;
  };
  chapters: Array<{
    id: string;
    /** e.g. "Chapter 1 · Down the Rabbit-Hole" */
    title: string;
    /** Plain text with paragraph breaks preserved as double-newline. */
    text: string;
  }>;
  /** Pre-paginated across all chapters. Left ready to drop into
   *  BookEditor via the existing /api/admin/books POST body.pages. */
  pages: BookPage[];
  /** Optional chapters-array in the shape the client renderer expects.
   *  Passed to books.chapters so chapter-book features (Continue,
   *  chapter-end cards) work automatically. */
  bookChapters: Array<{
    id: string;
    title: string;
    summary: string;
    pages: BookPage[];
    /** Publisher/license boilerplate moved to the end of the book. */
    isBackMatter?: boolean;
  }>;
  /** How many pages the parser produced — surfaced in the preview. */
  pageCount: number;
  /** Rick's Sep 25 (C-1): true when the source EPUB declares
   *  rendition:layout=pre-paginated. The importer emits one full-
   *  bleed page per spine item; the reader renders imageUrl as the
   *  primary content. Mixed reflowable+fixed books also flip this
   *  true when the majority of pages are fixed-layout. */
  isFixedLayout?: boolean;
  /** Diagnostic notes surfaced when parsing decisions were unusual —
   *  fallback paths taken, chapters skipped, etc. Shown in preview. */
  notes: string[];
  /** A Standard Ebooks book whose Imprint, Colophon and Uncopyright were
   *  condensed into the last chapter, one "About This Book" page (Rick's
   *  Oct 11 2026 guide). `original` holds those sections as pages so the
   *  import screen can keep them instead (see withPublishingPages). */
  publishingPages?: {
    aboutText: string;
    aboutPageCount: number;
    original: { bookChapters: ParsedEpub["bookChapters"]; pages: BookPage[] };
  };
}

export async function parseEpub(file: { name: string; zip: ZipLike }): Promise<ParsedEpub> {
  const notes: string[] = [];
  const zip = file.zip;

  // Case-insensitive file lookup — EPUB paths are supposed to be
  // case-sensitive but some producers (especially older converters)
  // ship inconsistent casing. Build a lowered→actual index once.
  const filesByLower = new Map<string, ZipEntry>();
  zip.forEach((_path, obj) => {
    if (!obj.dir) filesByLower.set(obj.name.toLowerCase(), obj);
  });
  const getFile = (path: string): ZipEntry | null => {
    if (!path) return null;
    // Direct hit.
    const direct = zip.file(path);
    if (direct) return direct;
    // Case-insensitive.
    const ci = filesByLower.get(path.toLowerCase());
    if (ci) return ci;
    // URL-decoded.
    try {
      const decoded = decodeURIComponent(path);
      const dec = zip.file(decoded) ?? filesByLower.get(decoded.toLowerCase());
      if (dec) return dec;
    } catch { /* ignore */ }
    return null;
  };

  // 1. Locate the OPF manifest via META-INF/container.xml.
  const containerFile = getFile("META-INF/container.xml");
  if (!containerFile) throw new Error("Not a valid EPUB (missing META-INF/container.xml).");
  const containerXml = await containerFile.async("string");
  const opfPath = extractRootfilePath(containerXml);
  if (!opfPath) throw new Error("Not a valid EPUB (container.xml has no rootfile).");
  const opfDir = opfPath.split("/").slice(0, -1).join("/");

  const opfFile = getFile(opfPath);
  if (!opfFile) throw new Error(`OPF file not found at ${opfPath}.`);
  const opfXml = await opfFile.async("string");

  // 2. Metadata + manifest + spine via proper DOM parsing.
  const opfDoc = parseXml(opfXml);
  if (!opfDoc) throw new Error("OPF is not valid XML.");

  const title = findTagText(opfDoc, "title", "dc") ?? file.name.replace(/\.epub$/i, "");
  const author = findTagText(opfDoc, "creator", "dc") ?? "";
  const language = findTagText(opfDoc, "language", "dc") ?? "en";
  const subjects = epubSubjects(opfDoc);
  const description = epubDescription(opfDoc);

  // Rick's Sep 25 (C-1): fixed-layout EPUB detection. Two spellings
  // to check — the whole-book default and per-item overrides. EPUB3
  // spec uses `rendition:layout` with value "pre-paginated" for fixed
  // pages; "reflowable" (default) is the text-flow model our existing
  // paginator handles. Any fixed-layout book gets one-page-per-spine
  // rendering with the illustration as full-bleed.
  let bookIsFixedLayout = false;
  const metaNodes = getByLocal(opfDoc, "meta");
  for (const m of metaNodes) {
    const prop = m.getAttribute("property");
    const name = (m.getAttribute("name") ?? "").toLowerCase();
    const content = (m.getAttribute("content") ?? "").trim().toLowerCase();
    if (prop === "rendition:layout" && (m.textContent ?? "").trim() === "pre-paginated") { bookIsFixedLayout = true; break; }
    // EPUB2-style and Kindle spellings.
    if (name === "rendition:layout" && content === "pre-paginated") { bookIsFixedLayout = true; break; }
    if (name === "fixed-layout" && content === "true") { bookIsFixedLayout = true; break; }
  }
  // Older Apple picture books declare it in iBooks display options.
  if (!bookIsFixedLayout) {
    const ibooks = getFile("META-INF/com.apple.ibooks.display-options.xml");
    if (ibooks) {
      const xml = await ibooks.async("string");
      if (/<option[^>]*name\s*=\s*["']fixed-layout["'][^>]*>\s*true\s*</i.test(xml)) bookIsFixedLayout = true;
    }
  }

  // Manifest — id → { href, mediaType }. `getByLocal` handles both
  // default-namespace OPFs (<item>) and prefixed OPFs (<opf:item>)
  // by combining getElementsByTagName + getElementsByTagNameNS.
  const manifestItems = new Map<string, { href: string; mediaType: string }>();
  const itemNodes = getByLocal(opfDoc, "item");
  for (const el of itemNodes) {
    const id = el.getAttribute("id");
    const href = el.getAttribute("href");
    const mediaType = el.getAttribute("media-type") ?? "";
    if (id && href) manifestItems.set(id, { href, mediaType });
  }
  if (manifestItems.size === 0) notes.push("Manifest had zero <item> elements — falling back to enumerating XHTML files.");

  // Spine — ordered list of idrefs + per-item layout override.
  // `itemref properties="rendition:layout-pre-paginated"` can flip
  // individual pages inside an otherwise reflowable book.
  const spineIds: string[] = [];
  const spineFixedLayoutById = new Map<string, boolean>();
  const itemrefNodes = getByLocal(opfDoc, "itemref");
  for (const el of itemrefNodes) {
    const idref = el.getAttribute("idref");
    if (!idref) continue;
    spineIds.push(idref);
    const props = el.getAttribute("properties") ?? "";
    if (/rendition:layout-pre-paginated/.test(props)) {
      spineFixedLayoutById.set(idref, true);
    } else if (/rendition:layout-reflowable/.test(props)) {
      spineFixedLayoutById.set(idref, false);
    }
  }

  // Assemble the ordered list of chapter files to read.
  interface ChapterFile { id: string; path: string; }
  const chapterFiles: ChapterFile[] = [];
  const resolveHref = (href: string): string => {
    // Strip any #fragment.
    const clean = href.split("#")[0];
    if (!clean) return "";
    // Absolute inside the zip.
    if (clean.startsWith("/")) return clean.slice(1);
    // Relative to OPF, with ../ and ./ segments resolved.
    const parts = (opfDir ? `${opfDir}/${clean}` : clean).split("/");
    const out: string[] = [];
    for (const part of parts) {
      if (part === "" || part === ".") continue;
      if (part === "..") { out.pop(); continue; }
      out.push(part);
    }
    return out.join("/");
  };

  // The book's own cover picture: EPUB 3 `properties="cover-image"`, or
  // EPUB 2 `<meta name="cover" content="item-id">`.
  let coverPath: string | null = null;
  for (const el of itemNodes) {
    if (/\bcover-image\b/.test(el.getAttribute("properties") ?? "")) { coverPath = resolveHref(el.getAttribute("href") ?? ""); break; }
  }
  if (!coverPath) {
    const id = metaNodes.find(m => (m.getAttribute("name") ?? "").toLowerCase() === "cover")?.getAttribute("content");
    const item = id ? manifestItems.get(id) : undefined;
    if (item && /^image\//.test(item.mediaType)) coverPath = resolveHref(item.href);
  }
  let coverImage: string | null = null;

  if (spineIds.length > 0 && manifestItems.size > 0) {
    for (const id of spineIds) {
      const item = manifestItems.get(id);
      if (!item) continue;
      // Only include text media types (some spines include images).
      if (item.mediaType && !/xhtml|html|xml/i.test(item.mediaType)) continue;
      chapterFiles.push({ id, path: resolveHref(item.href) });
    }
  }

  // Fallback A — if the spine yielded nothing usable, use the manifest
  // order for anything that looks like text content.
  if (chapterFiles.length === 0 && manifestItems.size > 0) {
    notes.push("Spine yielded no chapters — walking manifest for XHTML files.");
    for (const [id, item] of manifestItems.entries()) {
      if (item.mediaType && !/xhtml|html|xml/i.test(item.mediaType)) continue;
      if (!/\.x?html?$/i.test(item.href)) continue;
      chapterFiles.push({ id, path: resolveHref(item.href) });
    }
  }

  // Fallback B — enumerate every .xhtml / .html file in the zip in
  // alphabetical order. Absolute last resort for wildly non-standard
  // EPUBs.
  if (chapterFiles.length === 0) {
    notes.push("Manifest also empty — enumerating every XHTML file in the archive.");
    const paths = Array.from(filesByLower.values())
      .map(f => f.name)
      .filter(p => /\.x?html?$/i.test(p) && !/toc\.x?html?$/i.test(p) && !/nav\.x?html?$/i.test(p))
      .sort();
    for (const p of paths) chapterFiles.push({ id: p, path: p });
  }

  // 3. Load + extract each chapter file.
  // Rick's Build 32 review #A-7: also pull inline images so imported
  // EPUBs preserve their illustrations. Each image src referenced in
  // the chapter XHTML is resolved against the chapter file's directory,
  // loaded from the zip as bytes, and inlined as a data: URL (base64).
  // Rick's Sep 25 (C-1): fixed-layout support. Per-spine layout
  // override wins over the book default; each XHTML is tagged with
  // its resolved layout mode. Fixed-layout pages skip the sentence-
  // splitting paginator and emit ONE page carrying the illustration
  // as the primary content (imageUrl full-bleed) with any text as
  // caption. This matches the intent of pre-paginated picture books.
  type ParsedChapter = { id: string; title: string; text: string; images: string[]; isFixedLayout: boolean; isBackMatter?: boolean; flow?: FlowItem[] };
  let skippedGoodbye = 0;
  let flowPictures = 0;
  let extraPicturePages = 0;
  let droppedDecorations = 0;
  // Pictures from short illustration-plate files, waiting for a chapter.
  let pendingPlates: string[] = [];
  let platesKept = 0;
  const chapters: ParsedChapter[] = [];
  // Oct 2026: Standard Ebooks imprint/colophon/uncopyright and the
  // Project Gutenberg header/license are kept (attribution must stay)
  // but moved behind the story so the book opens on page one of it.
  const backMatter: ParsedChapter[] = [];
  let skippedShort = 0;
  let trimmedPages = 0;
  // Oct 2026 (Rick's illustrated-book guide): a flowing book is read the
  // way an ebook reader reads it (readFlowingBook). Fixed-layout picture
  // books keep the page-by-page path below.
  const fixedItems = chapterFiles.filter(c => (spineFixedLayoutById.has(c.id) ? spineFixedLayoutById.get(c.id)! : bookIsFixedLayout)).length;
  const fixedBook = bookIsFixedLayout || (chapterFiles.length > 0 && fixedItems * 2 > chapterFiles.length);
  if (!fixedBook) {
    const toc = await readToc(opfDoc, opfPath, getFile);
    const story = await readFlowingBook({
      files: chapterFiles,
      getFile,
      isFixed: (id) => spineFixedLayoutById.get(id) ?? false,
      coverPath,
      toc,
      title,
    });
    if (!coverImage) coverImage = story.coverImage;
    for (const c of story.chapters) chapters.push({ id: c.id, title: c.title, text: c.text, images: [], isFixedLayout: false, flow: c.flow });
    for (const b of story.backMatter) backMatter.push({ id: b.id, title: b.title, text: b.text, images: [], isFixedLayout: false, isBackMatter: true });
    notes.push(...story.notes);
  }
  for (const { id, path } of (fixedBook ? chapterFiles : [])) {
    const chapFile = getFile(path);
    if (!chapFile) continue;
    const raw = await chapFile.async("string");
    const pg = splitGutenbergBoilerplate(raw);
    for (const block of pg.blocks) {
      const parsedBlock = extractPlainText(block.html);
      if (parsedBlock.text.trim().length < 60) continue;
      backMatter.push({
        id: `${id}-${block.kind}`,
        title: block.kind === "pg-header" ? (parsedBlock.heading || "Project Gutenberg") : "Project Gutenberg License",
        text: parsedBlock.text,
        images: [],
        isFixedLayout: false,
        isBackMatter: true,
      });
    }
    const xhtml = pg.rest;
    // Rick, Oct 2026: a NeverMiss goodbye page inside the EPUB became
    // "Chapter 2". NeverMiss adds its own closing page, once.
    if (isNeverMissGoodbye(xhtml)) { skippedGoodbye++; continue; }
    const isBoilerplate = isPublisherBoilerplate(path, xhtml);
    const { text, heading } = extractPlainText(xhtml);
    const itemIsFixed = spineFixedLayoutById.has(id) ? spineFixedLayoutById.get(id)! : bookIsFixedLayout;
    // Fixed-layout pages: don't skip on short text (many pages are
    // image-only). Reflowable pages: keep the < 60 char skip, but a
    // stand-alone illustration plate's picture rides with the next chapter.
    if (!itemIsFixed && text.trim().length < 60) {
      skippedShort++;
      const plateDir = path.split("/").slice(0, -1).join("/");
      // The cover page: its picture opens the book (it used to be glued
      // into the first chapter's pictures).
      const hrefs = extractImageHrefs(xhtml);
      const coverFile = /epub:type\s*=\s*["'][^"']*\bcover\b/i.test(xhtml) || /(^|\/)cover\.x?html?$/i.test(path);
      if (!coverImage && hrefs.length === 1 && (coverFile || (coverPath && resolveAgainst(plateDir, hrefs[0]) === coverPath))) {
        const img = await loadImageAsDataUrl(hrefs[0], plateDir, getFile);
        if (img) { coverImage = img.dataUrl; continue; }
      }
      for (const href of hrefs) {
        const img = await loadImageAsDataUrl(href, plateDir, getFile);
        if (img) pendingPlates.push(img.dataUrl);
      }
      continue;
    }
    // Resolve every <img src="..."> href against the chapter's own dir,
    // load its bytes, and encode as a data URL. Images that fail to
    // resolve are silently dropped (partial success beats hard failure).
    const chapterDir = path.split("/").slice(0, -1).join("/");
    const imageHrefs = extractImageHrefs(xhtml);
    // Rick, Oct 2026 (Jeremy Fisher): pictures in a flowing story stay
    // where they are in it, in order, instead of being pulled out and
    // spread over the chapter's pages as small stacked pictures.
    if (!itemIsFixed && !isBoilerplate && imageHrefs.length > 0) {
      const flow = await buildFlow(xhtml, heading, chapterDir, getFile);
      if (flow.some(f => f.kind === "img")) {
        if (pendingPlates.length > 0) {
          flow.unshift(...pendingPlates.map((url): FlowItem => ({ kind: "img", url })));
          platesKept += pendingPlates.length;
          pendingPlates = [];
        }
        flowPictures += flow.filter(f => f.kind === "img").length;
        chapters.push({ id, title: heading || `Chapter ${chapters.length + 1}`, text, images: [], isFixedLayout: false, flow });
        continue;
      }
    }
    const loaded: Array<{ url: string; area: number }> = [];
    for (const href of imageHrefs) {
      // Fixed-layout pages show their pictures full-bleed; scans of an
      // open book often carry white margins that make them render small.
      const img = await loadImageAsDataUrl(href, chapterDir, getFile, {
        trimBorders: itemIsFixed,
        onTrimmed: () => { trimmedPages++; },
      });
      if (img) loaded.push({ url: img.dataUrl, area: img.width * img.height });
    }
    // Rick, Oct 2026: a picture-book page file can hold more than one
    // picture (both halves of a spread, or several pages in one file).
    // Every real picture is kept; only small decorations next to a big
    // picture (ornaments, page-number badges) are dropped.
    let imageDataUrls = loaded.map(i => i.url);
    if (itemIsFixed && loaded.length > 1) {
      const biggest = Math.max(...loaded.map(i => i.area));
      const kept = loaded.filter(i => i.area === 0 || biggest === 0 || i.area >= biggest * 0.2);
      droppedDecorations += loaded.length - kept.length;
      imageDataUrls = kept.map(i => i.url);
    }
    // Fixed-layout page with no image AND no text — nothing to show. Skip.
    if (itemIsFixed && text.trim().length === 0 && imageDataUrls.length === 0) {
      skippedShort++;
      continue;
    }
    if (isBoilerplate) {
      backMatter.push({ id, title: heading || "About this edition", text, images: imageDataUrls, isFixedLayout: itemIsFixed, isBackMatter: true });
      continue;
    }
    if (!itemIsFixed && pendingPlates.length > 0) {
      imageDataUrls = [...pendingPlates, ...imageDataUrls];
      platesKept += pendingPlates.length;
      pendingPlates = [];
    }
    chapters.push({
      id,
      title: heading || `Chapter ${chapters.length + 1}`,
      text,
      images: imageDataUrls,
      isFixedLayout: itemIsFixed,
    });
  }
  if (pendingPlates.length > 0) {
    // Plates after the last chapter go with it.
    const last = [...chapters].reverse().find(c => !c.isFixedLayout && !c.isBackMatter);
    if (last) { last.images.push(...pendingPlates); platesKept += pendingPlates.length; }
    pendingPlates = [];
  }
  if (platesKept > 0) notes.push(`Kept ${platesKept} illustration${platesKept === 1 ? "" : "s"} from picture-only pages.`);
  if (skippedShort > 0) notes.push(`Skipped ${skippedShort} short file${skippedShort === 1 ? "" : "s"} (front matter, TOC, or copyright pages).`);
  // Rick's Standard Ebooks end pages (Oct 11 2026 guide): the Imprint,
  // Colophon and Uncopyright become one short "About This Book" page.
  const se = standardEbooksAbout(opfDoc, title, author, backMatter);
  // The three sections as they are, for the import screen's "keep the
  // original pages" choice.
  const seOriginal = se && "text" in se ? backMatter.filter(b => SE_PUBLISHING_PAGE.test(b.title.trim())) : [];
  // Only when there is something to replace: a book that carries Standard
  // Ebooks details but none of those pages (Rick's own Jeremy Fisher, or
  // an EPUB he already condensed) is left as it is.
  if (se && "text" in se && seOriginal.length > 0) {
    for (let i = backMatter.length - 1; i >= 0; i--) {
      if (SE_PUBLISHING_PAGE.test(backMatter[i].title.trim())) backMatter.splice(i, 1);
    }
    backMatter.push({ id: "about-this-book", title: ABOUT_THIS_BOOK, text: se.text, images: [], isFixedLayout: false, isBackMatter: true });
    notes.push(`Condensed the Standard Ebooks Imprint, Colophon and Uncopyright into one "About This Book" page after the story.`);
  } else if (se && "review" in se && backMatter.some(b => SE_PUBLISHING_PAGE.test(b.title.trim()))) {
    notes.push(`Warning: rights need a look. ${se.review} Its Imprint, Colophon and Uncopyright were kept as they are.`);
  }
  if (backMatter.length > 0) {
    const moved = backMatter.filter(b => b.title !== ABOUT_THIS_BOOK);
    if (moved.length > 0) notes.push(`Moved ${moved.length} publisher/license section${moved.length === 1 ? "" : "s"} (${moved.map(b => b.title).join(", ")}) to the end of the book.`);
    chapters.push(...backMatter);
  }
  const storyChapterCount = chapters.filter(c => !c.isBackMatter).length;
  const totalImages = chapters.reduce((n, c) => n + c.images.length, 0);
  if (totalImages > 0) notes.push(`Extracted ${totalImages} inline image${totalImages === 1 ? "" : "s"}.`);
  if (flowPictures > 0) notes.push(`Kept ${flowPictures} picture${flowPictures === 1 ? "" : "s"} in story order, each on its own page next to its words.`);
  if (skippedGoodbye > 0) notes.push("Skipped the book's own NeverMiss goodbye page (NeverMiss adds its closing page once, at the end).");
  const fixedLayoutPages = chapters.filter(c => c.isFixedLayout).length;
  if (fixedLayoutPages > 0) notes.push(`Fixed-layout: ${fixedLayoutPages} page${fixedLayoutPages === 1 ? "" : "s"} rendered full-bleed.`);
  if (trimmedPages > 0) notes.push(`Trimmed white borders on ${trimmedPages} picture page${trimmedPages === 1 ? "" : "s"}.`);

  // The book is fixed-layout if the OPF default says so OR if the
  // majority of pages are fixed-layout via per-spine override.
  const fixedCount = chapters.filter(c => c.isFixedLayout).length;
  const isFixedLayout = bookIsFixedLayout || (chapters.length > 0 && fixedCount * 2 > chapters.length);

  // 4. Paginate. Each chapter becomes its own group of pages so the
  // iPad renderer's chapter-end cards fire at natural boundaries.
  // Fixed-layout chapters emit ONE page (imageUrl full-bleed +
  // caption). Reflowable chapters run through the text paginator +
  // distribute inline images across pages.
  const bookChapters: ParsedEpub["bookChapters"] = [];
  const flatPages: BookPage[] = [];
  let skippedCoverPictures = 0;
  let chapterNumber = 0;
  chapters.forEach((chap) => {
    // A text book (not fixed-layout) can still have a fixed-layout cover
    // page: skip that picture-only page so the real chapters keep their
    // numbers and the book opens on its title page.
    if (!isFixedLayout && chap.isFixedLayout && !chap.text.trim()) {
      if (!coverImage && chap.images[0]) coverImage = chap.images[0];
      else skippedCoverPictures++;
      return;
    }
    const chapIndex = chapterNumber++;
    let paginated: BookPage[];
    if (chap.isFixedLayout) {
      // One full-bleed page per picture, in document order (Rick, Oct
      // 2026: extra pictures in a page file used to be dropped). Any text
      // rides along as the first page's caption.
      const caption = chap.text.trim().slice(0, 2000);
      if (chap.images.length === 0) {
        paginated = [{ leftBody: "", rightBody: caption, rightIsTitle: false }];
      } else {
        paginated = chap.images.map((url, i) => ({
          leftBody: "",
          rightBody: i === 0 ? caption : "",
          rightIsTitle: false,
          imageUrl: url,
        }));
        extraPicturePages += chap.images.length - 1;
      }
    } else if (chap.flow) {
      paginated = paginateFlow(chap.flow, chap.title, chapIndex);
      if (paginated.length === 0) return;
    } else if (chap.title === ABOUT_THIS_BOOK) {
      // Rick's guide: one short page, never cut mid-sentence. The title
      // and credits on the left, the rights and the note on the right;
      // the iPad reflows it when Nana makes the text bigger.
      const first = paginateChapter(chap.text, chap.title, chapIndex, ABOUT_THIS_BOOK)[0];
      const blocks = chap.text.split("\n\n");
      // The right half opens a new paragraph (the rights), not the end of
      // the source line.
      paginated = [{ ...(first ?? { rightIsTitle: false }), leftBody: blocks.slice(0, 2).join("\n\n"), rightBody: blocks.slice(2).join("\n\n"), rightPara: true }];
    } else {
      paginated = paginateChapter(chap.text, chap.title, chapIndex, chap.isBackMatter ? backMatterLabel(chap.title) : undefined);
      if (paginated.length === 0) return;
      // Distribute images across the chapter's pages evenly so a
      // chapter with 8 illustrations doesn't dump them all on page 1.
      // Round-robin allocation feels natural even when image count
      // doesn't divide cleanly into page count.
      if (chap.images.length > 0 && paginated.length > 0) {
        const buckets: string[][] = paginated.map(() => []);
        chap.images.forEach((img, i) => {
          buckets[i % paginated.length].push(img);
        });
        paginated.forEach((pg, i) => {
          if (buckets[i].length > 0) {
            paginated[i] = { ...pg, images: buckets[i] };
          }
        });
      }
    }
    if (paginated.length === 0) return;
    if (chap.isBackMatter) {
      // Page-level flag too: the server skips these when writing Nana prompts.
      paginated = paginated.map(pg => ({ ...pg, isBackMatter: true }));
    }
    // Rick, Oct 2026: a picture book is one story. Every spine file used
    // to become a "chapter", which fired a chapter pop-up on each turn.
    if (isFixedLayout) {
      flatPages.push(...paginated);
      return;
    }
    bookChapters.push({
      id: `ch${bookChapters.length + 1}`,
      title: chap.isBackMatter
        ? backMatterLabel(chap.title)
        : /^(Chapter|Part \d)/.test(chap.title) ? chap.title : `Chapter ${chapIndex + 1} · ${chap.title}`,
      summary: firstSentence(chap.text, 140),
      // Picture data lives in `pages` only; the chapter copy is for
      // boundaries and text (otherwise every image was uploaded twice).
      pages: paginated.map(({ imageUrl: _img, images: _imgs, ...rest }) => { void _img; void _imgs; return rest; }),
      ...(chap.isBackMatter ? { isBackMatter: true } : {}),
    });
    flatPages.push(...paginated);
  });

  if (flatPages.length === 0) {
    // Even after all fallbacks we found nothing readable. Surface a
    // hard error so the admin sees it in the modal instead of
    // silently creating a blank book.
    throw new Error(
      "Couldn't find any readable page content in this EPUB. " +
      "It may be DRM-protected, image-only, or use an unusual layout. " +
      `Diagnostics: ${notes.join(" ") || "(none)"}`
    );
  }

  if (extraPicturePages > 0) notes.push(`Kept ${extraPicturePages} extra picture${extraPicturePages === 1 ? "" : "s"} from shared page files as their own pages.`);
  if (droppedDecorations > 0) notes.push(`Skipped ${droppedDecorations} small decoration${droppedDecorations === 1 ? "" : "s"} next to full-page pictures.`);
  if (isFixedLayout) notes.push("Picture book: kept as one story (no chapters, no chapter pop-ups).");

  // A title page only when the book has no cover of its own. Rick, Oct
  // 2026: on picture books it sat in front of the real cover (and its
  // page count threw chapter lookups off by one page).
  if (skippedCoverPictures > 0) notes.push(`Skipped ${skippedCoverPictures} picture-only cover page${skippedCoverPictures === 1 ? "" : "s"} (text books open on a title page).`);
  const hasOwnCover = isFixedLayout && !!flatPages[0]?.imageUrl;
  // Rick, Oct 2026: the title page showed importer counts ("2 chapters ·
  // 8 pages") that families saw and that never matched the page count
  // on the iPad. A book with its own cover opens on it instead.
  const pages: BookPage[] = hasOwnCover
    ? flatPages
    : coverImage
      ? [{ imageUrl: coverImage, leftBody: "", rightBody: "", rightIsTitle: false, rightTitle: title, rightTitleSub: author ? `by ${author}` : "" }, ...flatPages]
      : [{
          rightIsTitle: true,
          rightTitle: title,
          rightTitleSub: author ? `by ${author}` : "",
          rightBody: "",
        }, ...flatPages];
  if (hasOwnCover || coverImage) notes.push("Used the book's own cover as the first page.");

  // Standard Ebooks: the original Imprint, Colophon and Uncopyright as
  // pages too, ready to swap in for the About page.
  let publishingPages: ParsedEpub["publishingPages"];
  const aboutChapter = bookChapters[bookChapters.length - 1];
  if (seOriginal.length > 0 && aboutChapter?.title === ABOUT_THIS_BOOK) {
    const origChapters: ParsedEpub["bookChapters"] = [];
    const origPages: BookPage[] = [];
    for (const b of seOriginal) {
      const label = backMatterLabel(b.title);
      const pg = paginateChapter(b.text, b.title, 0, label).map(p => ({ ...p, isBackMatter: true }));
      if (pg.length === 0) continue;
      origChapters.push({ id: `${b.id}-original`, title: label, summary: firstSentence(b.text, 140), pages: pg, isBackMatter: true });
      origPages.push(...pg);
    }
    publishingPages = {
      aboutText: chapters.find(c => c.title === ABOUT_THIS_BOOK)?.text ?? "",
      aboutPageCount: aboutChapter.pages.length,
      original: { bookChapters: origChapters, pages: origPages },
    };
  }

  return {
    suggestedId: slugify(title || file.name.replace(/\.epub$/i, "")),
    metadata: { title, author, language, subjects, description },
    chapters: chapters.map(({ id, title, text }) => ({ id, title, text })),
    pages,
    bookChapters,
    pageCount: pages.length,
    isFixedLayout,
    notes,
    ...(publishingPages ? { publishingPages } : {}),
  };
}

/** The import with or without the Standard Ebooks condensing: `false`
 *  swaps the "About This Book" page back for the book's own Imprint,
 *  Colophon and Uncopyright (the import screen's checkbox). */
export function withPublishingPages(parsed: ParsedEpub, condense: boolean): ParsedEpub {
  const pp = parsed.publishingPages;
  if (condense || !pp) return parsed;
  const pages = [...parsed.pages.slice(0, parsed.pages.length - pp.aboutPageCount), ...pp.original.pages];
  const bookChapters = [...parsed.bookChapters.slice(0, -1), ...pp.original.bookChapters];
  return { ...parsed, pages, bookChapters, pageCount: pages.length };
}

// ────────────────────────── helpers ──────────────────────────

/**
 * Return every element with the given local name, regardless of XML
 * namespace or prefix. `getElementsByTagName("item")` misses
 * `<opf:item>` when the OPF uses a prefixed manifest (rare but
 * legal); getElementsByTagNameNS with "*" catches those. We union
 * both so either style parses cleanly.
 */
function getByLocal(doc: Document, localName: string): Element[] {
  const seen = new Set<Element>();
  const out: Element[] = [];
  const push = (el: Element) => { if (!seen.has(el)) { seen.add(el); out.push(el); } };
  const a = doc.getElementsByTagNameNS("*", localName);
  for (let i = 0; i < a.length; i++) push(a[i]);
  const b = doc.getElementsByTagName(localName);
  for (let i = 0; i < b.length; i++) push(b[i]);
  return out;
}

function parseXml(xml: string): XMLDocument | null {
  try {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    // parsererror check — DOMParser doesn't throw, it embeds an error node.
    if (doc.getElementsByTagName("parsererror").length > 0) return null;
    return doc;
  } catch { return null; }
}

/**
 * Find text content of a tag by local name. Optionally scope to a
 * known namespace prefix (e.g. "dc" for Dublin Core). Handles both
 * `<dc:title>` and `<title xmlns:dc="...">` shapes.
 */
function findTagText(doc: Document, localName: string, nsPrefix?: string): string | null {
  // Try qualified name first (dc:title).
  if (nsPrefix) {
    const qualified = doc.getElementsByTagName(`${nsPrefix}:${localName}`);
    if (qualified.length > 0) {
      const t = qualified[0].textContent;
      if (t && t.trim()) return t.trim();
    }
  }
  // getElementsByTagNameNS with wildcard — matches regardless of prefix.
  const nsAny = doc.getElementsByTagNameNS("*", localName);
  if (nsAny.length > 0) {
    const t = nsAny[0].textContent;
    if (t && t.trim()) return t.trim();
  }
  // Bare local name.
  const local = doc.getElementsByTagName(localName);
  if (local.length > 0) {
    const t = local[0].textContent;
    if (t && t.trim()) return t.trim();
  }
  return null;
}

/**
 * Rick's Dec 9 ask: book prep tools put suggested tags in dc:subject (one per
 * element, or "Animals, Adventure; Family" in one). Plain, trimmed, no repeats.
 */
function epubSubjects(doc: Document): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const el of getByLocal(doc, "subject")) {
    for (const part of (el.textContent ?? "").split(/[,;\n]+/)) {
      const t = part.replace(/\s+/g, " ").trim().slice(0, 80);
      if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
    }
  }
  return out.slice(0, 30);
}

/** dc:description as plain text: some tools put escaped HTML (<p>…</p>) inside it. */
function epubDescription(doc: Document): string {
  const raw = findTagText(doc, "description", "dc") ?? "";
  if (!raw) return "";
  let text = raw;
  if (/<[a-z!/]/i.test(raw)) {
    try { text = new DOMParser().parseFromString(raw, "text/html").body.textContent ?? raw; } catch { /* keep raw */ }
  }
  return text.replace(/\s+/g, " ").trim().slice(0, 2000);
}

function extractRootfilePath(containerXml: string): string | null {
  const doc = parseXml(containerXml);
  if (doc) {
    const nodes = doc.getElementsByTagName("rootfile");
    for (let i = 0; i < nodes.length; i++) {
      const p = nodes[i].getAttribute("full-path");
      if (p) return p;
    }
  }
  // Regex fallback if DOM parse failed for some reason.
  const m = containerXml.match(/full-path=["']([^"']+)["']/);
  return m ? m[1] : null;
}

/**
 * Turn XHTML into paragraph-preserving plain text + pick out an <h1>
 * or <h2> as the chapter title if present.
 */
function extractPlainText(xhtml: string): { text: string; heading: string | null } {
  // Grab the first h1/h2/h3 for the chapter title.
  const headingMatch = xhtml.match(/<h[123][^>]*>([\s\S]*?)<\/h[123]>/i);
  const heading = headingMatch ? decodeEntities(stripInner(headingMatch[1])).trim() : null;

  let text = htmlToText(xhtml);
  if (heading) text = dropLeadingHeading(text, heading);
  return { text, heading };
}

/** Plain text with paragraph breaks as a blank line and line breaks kept. */
function htmlToText(html: string): string {
  // Normalize paragraphs — replace closing </p> with double-newline
  // so paragraph structure survives the tag strip.
  const text = html
    // Kill anything inside <head>/<script>/<style>.
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    // Line breaks and tabs in the source are only spaces (as in a
    // browser); <br> and block ends make the breaks. Indented markup used
    // to turn a dedication's lines into separate paragraphs.
    .replace(/\s+/g, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|section|article|blockquote)>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return decodeEntities(text);
}

/** The heading is shown as the chapter opener; drop it from the start of
 *  the story text so it isn't read twice (a lone "I" became a drop cap in
 *  front of the first sentence). Only an exact heading paragraph. */
function dropLeadingHeading(text: string, heading: string): string {
  const first = text.split(/\n\s*\n/)[0] ?? "";
  if (first.replace(/\s+/g, " ").trim() === heading.replace(/\s+/g, " ").trim()) {
    return text.slice(first.length).replace(/^\s+/, "");
  }
  return text;
}

type FlowItem = { kind: "text"; text: string } | { kind: "img"; url: string; caption?: string; full?: boolean };

/** A chapter's words and pictures in reading order. */
async function buildFlow(
  xhtml: string,
  heading: string | null,
  dir: string,
  getFile: (path: string) => ZipEntry | null,
): Promise<FlowItem[]> {
  const body = xhtml.replace(/^[\s\S]*?<body\b[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, "");
  const parts = body.split(/(<img\b[^>]*>|<(?:svg:)?svg\b[\s\S]*?<\/(?:svg:)?svg>)/i);
  const out: FlowItem[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      const href = extractImageHrefs(parts[i])[0];
      if (!href) continue;
      const img = await loadImageAsDataUrl(href, dir, getFile);
      if (!img) continue;
      // Ornaments and dingbats are not pictures.
      if (img.width > 0 && img.height > 0 && img.width * img.height < 160 * 160) continue;
      out.push({ kind: "img", url: img.dataUrl });
    } else {
      let text = htmlToText(parts[i]);
      if (i === 0 && heading) text = dropLeadingHeading(text, heading);
      if (text.trim()) out.push({ kind: "text", text });
    }
  }
  return out;
}

// ── Flowing books (Oct 2026) ─────────────────────────────────────────────
// Rick's illustrated-book guide: read the book the way an ebook reader
// does, every file in reading order into one stream of headings,
// paragraphs and pictures, then find the chapters from whichever source
// really splits the story into sections: the table of contents, the
// book's own contents page, its headings or its files. Every word and
// picture of the story is kept, in order. (Gutenberg books used to lose
// the words of short page files, Oz lost its 24 chapters, Alice lost the
// first letter of each chapter, and a picture book got a chapter per page.)

type TocEntry = { path: string; frag: string | null; label: string };
type StoryText = { t: "text"; text: string; links?: Array<{ target: string; label: string }> };
type StoryImg = { t: "img"; path: string; alt: string; caption?: string; full?: boolean };
type StoryBlock = { t: "head"; level: number; text: string } | StoryText | StoryImg;
type FlowChapter = { id: string; title: string; text: string; flow: FlowItem[] };

const SKIP_TAGS = new Set(["script", "style", "head", "title", "nav", "noscript", "template"]);
const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "aside", "header", "footer", "main", "blockquote", "figure", "center",
  "ul", "ol", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tr", "td", "th", "pre", "hr", "address", "body",
]);
// Lines that are front matter, not story (title page, publisher, copyright).
const FRONT_MATTER_RE = /\b(copyright|all rights reserved|printed in|publishers?|author of|illustrated by|illustrations by|project gutenberg|e-?book|transcriber)\b|&\s*co\b|^\s*by\s*$/i;
// Sections that only list the book's parts.
const NAV_SECTION_RE = /^\s*(table of )?contents\b|^\s*list of (the )?(illustrations|plates|chapters|figures|pictures)\b|^\s*illustrations\s*$/i;
// Sections that belong behind the story.
const BACK_SECTION_RE = /transcriber|^\s*(end)?notes?\b|footnotes|glossary|^\s*index\b|colophon|imprint|uncopyright|about the author/i;
// Labels that name chapters.
const CHAPTER_LABEL_RE = /^\s*(chapter|chap\.|book|part|stave|story|section|letter|canto|act)\b|^\s*[ivxlc]+\b\.?|^\s*\d+\b/i;
const XLINK = "http://www.w3.org/1999/xlink";
const OPS = "http://www.idpf.org/2007/ops";

function dirOf(path: string): string {
  return path.split("/").slice(0, -1).join("/");
}

function parseHtml(xml: string): Document | null {
  try {
    const d = new DOMParser().parseFromString(xml, "application/xhtml+xml");
    if (d.getElementsByTagName("parsererror").length === 0) return d;
  } catch { /* fall through */ }
  try { return new DOMParser().parseFromString(xml, "text/html"); } catch { return null; }
}

function epubType(el: Element): string {
  return (el.getAttribute("epub:type") ?? el.getAttributeNS(OPS, "type") ?? "").toLowerCase();
}

function cleanText(s: string): string {
  return s
    .replace(/[\u00ad\ufeff\u200b]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** "CHAPTER I.—The Cyclone." → "Chapter I · The Cyclone". */
function chapterTitle(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim().replace(/[.:;,]+$/, "").replace(/^chapters?\s*:\s*/i, "");
  s = s.replace(/^((?:chapter|book|part|stave|story)\s+[\w.]+?)\.?\s*[—–-]+\s*/i, "$1 · ");
  if (/[A-Z]/.test(s) && s === s.toUpperCase()) s = titleCase(s);
  // Each part on its own: "CHAPTER I" · "Down the Rabbit-Hole".
  s = s.split(" · ").map(p => (/[A-Z]/.test(p) && p === p.toUpperCase() && p.length > 1 ? titleCase(p) : p)).join(" · ");
  return s;
}
function titleCase(s: string): string {
  const small = new Set(["a", "an", "the", "of", "in", "on", "and", "to", "for", "with", "at", "by", "from", "or", "as"]);
  return s.split(/(\s+)/).map((w, i) => {
    if (/^\s+$/.test(w)) return w;
    if (/^[IVXLC]+\.?$/.test(w)) return w; // roman numerals stay
    const lower = w.toLowerCase();
    if (i > 0 && small.has(lower.replace(/[^a-z]/g, ""))) return lower;
    return lower.replace(/^(\W*)(\w)/, (_m, p: string, c: string) => p + c.toUpperCase());
  }).join("");
}

/** The book's table of contents (EPUB 3 nav, or EPUB 2 NCX), in order. */
async function readToc(opfDoc: Document, opfPath: string, getFile: (path: string) => ZipEntry | null): Promise<TocEntry[]> {
  const opfDir = dirOf(opfPath);
  const items = getByLocal(opfDoc, "item");
  const out: TocEntry[] = [];
  const add = (fromDir: string, href: string | null, label: string) => {
    if (!href) return;
    const [p, f] = href.split("#");
    const path = p ? resolveAgainst(fromDir, p) : "";
    if (!path) return;
    out.push({ path, frag: f ? decodeURIComponent(f) : null, label: cleanText(label).replace(/\n/g, " ") });
  };
  const nav = items.find(el => /\bnav\b/.test(el.getAttribute("properties") ?? ""));
  if (nav) {
    const navPath = resolveAgainst(opfDir, nav.getAttribute("href") ?? "");
    const file = getFile(navPath);
    const doc = file ? parseHtml(await file.async("string")) : null;
    if (doc) {
      const navs = Array.from(doc.getElementsByTagName("nav"));
      const toc = navs.find(n => /\btoc\b/.test(epubType(n))) ?? navs[0];
      if (toc) for (const a of Array.from(toc.getElementsByTagName("a"))) add(dirOf(navPath), a.getAttribute("href"), a.textContent ?? "");
    }
  }
  if (out.length > 0) return out;
  const ncx = items.find(el => /dtbncx/.test(el.getAttribute("media-type") ?? ""));
  if (ncx) {
    const ncxPath = resolveAgainst(opfDir, ncx.getAttribute("href") ?? "");
    const file = getFile(ncxPath);
    const doc = file ? parseXml(await file.async("string")) : null;
    if (doc) {
      for (const pt of getByLocal(doc, "navPoint")) {
        const label = getByLocal(pt as unknown as Document, "text")[0]?.textContent ?? "";
        const src = getByLocal(pt as unknown as Document, "content")[0]?.getAttribute("src") ?? null;
        add(dirOf(ncxPath), src, label);
      }
    }
  }
  return out;
}

/** One file's body as story blocks. `bigPicture` maps a linked file (a
 *  Gutenberg full-size picture page) to its picture. */
function fileBlocks(
  doc: Document,
  path: string,
  anchors: Map<string, number>,
  blocks: StoryBlock[],
  bigPicture: Map<string, string>,
): void {
  const dir = dirOf(path);
  const body = doc.getElementsByTagName("body")[0] ?? doc.documentElement;
  let para = "";
  let links: Array<{ target: string; at: number; end: number }> = [];
  let lastImg: StoryImg | null = null;
  let letter = "";
  const lineAt = (s: string, at: number) => cleanText(s.slice(s.lastIndexOf("\n", at - 1) + 1, s.indexOf("\n", at) < 0 ? undefined : s.indexOf("\n", at)));
  const flush = () => {
    if (letter && para.trim()) { para = letter + para; letter = ""; }
    const text = cleanText(para);
    if (text) {
      const ls = links.map(l => {
        const line = lineAt(para, l.at);
        const sameLine = links.filter(m => lineAt(para, m.at) === line).length;
        return { target: l.target, label: sameLine > 1 ? cleanText(para.slice(l.at, l.end)) : line };
      }).filter(l => l.label);
      blocks.push(ls.length > 0 ? { t: "text", text, links: ls } : { t: "text", text });
      lastImg = null;
    }
    para = "";
    links = [];
  };
  const markIds = (el: Element, at: number) => {
    const id = el.getAttribute("id");
    if (id) anchors.set(`${path}#${id}`, at);
    for (const d of Array.from(el.querySelectorAll("[id]"))) anchors.set(`${path}#${d.getAttribute("id")}`, at);
  };
  const walk = (node: Node, linkTo: string | null) => {
    if (node.nodeType === 3) {
      const v = (node.nodeValue ?? "").replace(/[\s\u00a0]+/g, " ");
      // A first letter drawn as a picture (Gutenberg drop caps) joins the
      // word it starts: "A" + "LICE was beginning".
      if (letter && v.trim()) { para += letter + v.replace(/^\s+/, ""); letter = ""; return; }
      para += v;
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    const cls = ` ${(el.getAttribute("class") ?? "").toLowerCase()} `;
    const type = epubType(el);
    if (SKIP_TAGS.has(tag) || /pagebreak|noteref/.test(type) || /\s(pagenum|pageno|page-?number|x-ebookmaker-pageno)\s/.test(cls) || el.getAttribute("aria-hidden") === "true") return;
    if (el.getAttribute("id")) anchors.set(`${path}#${el.getAttribute("id")}`, blocks.length);
    if (tag === "br") { para += "\n"; return; }
    if (/^h[1-6]$/.test(tag)) {
      flush();
      const text = cleanText((el.textContent ?? "").replace(/\s+/g, " "));
      markIds(el, blocks.length);
      if (text) blocks.push({ t: "head", level: Number(tag[1]), text });
      return;
    }
    if (tag === "img" || tag === "image") {
      const src = el.getAttribute("src") ?? el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? el.getAttributeNS(XLINK, "href");
      if (!src || src.startsWith("data:")) return;
      const alt = (el.getAttribute("alt") ?? "").trim();
      if (/^["“'‘(]?[A-Z]$/.test(alt)) { letter = alt; return; }
      flush();
      // A small picture linked to its full-size page (Gutenberg): use the big one.
      const big = linkTo ? (bigPicture.get(linkTo.split("#")[0]) ?? (/\.(jpe?g|png|gif|webp)$/i.test(linkTo) ? linkTo : null)) : null;
      const img: StoryImg = { t: "img", path: big ?? resolveAgainst(dir, src), alt: alt || (el.getAttribute("title") ?? "") };
      blocks.push(img);
      lastImg = img;
      return;
    }
    const text = () => cleanText((el.textContent ?? "").replace(/\s+/g, " "));
    if (tag === "figcaption" || /\scaption\s/.test(cls)) {
      flush();
      const t = text().replace(/\s*\[copyright[^\]]*\]\s*/gi, " ").trim();
      const prev = lastImg as StoryImg | null;
      if (t) { if (prev && !prev.caption) prev.caption = t; else blocks.push({ t: "text", text: t }); }
      return;
    }
    // A chapter title styled as a line, not a heading (Gutenberg's Alice).
    if (BLOCK_TAGS.has(tag) && /\s(chapter|chap|chapterhead|chapter-?title|chaptitle|chapter-?heading)\s/.test(cls)) {
      const t = text();
      if (t && t.length <= 80) { flush(); markIds(el, blocks.length); blocks.push({ t: "head", level: 2, text: t }); return; }
    }
    const isBlock = BLOCK_TAGS.has(tag);
    if (isBlock) flush();
    let target = linkTo;
    if (tag === "a") {
      const href = el.getAttribute("href") ?? el.getAttributeNS(XLINK, "href");
      if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) {
        const [p, f] = href.split("#");
        const tpath = p ? resolveAgainst(dir, p) : path;
        target = f ? `${tpath}#${decodeURIComponent(f)}` : tpath;
        links.push({ target, at: para.length, end: para.length });
      }
    }
    const link = tag === "a" ? links[links.length - 1] : undefined;
    for (const c of Array.from(el.childNodes)) walk(c, tag === "a" ? target : linkTo);
    if (link && link.end === link.at) link.end = para.length;
    if (isBlock) flush();
  };
  walk(body, null);
  flush();
}

async function readFlowingBook(o: {
  files: Array<{ id: string; path: string }>;
  getFile: (path: string) => ZipEntry | null;
  isFixed: (id: string) => boolean;
  coverPath: string | null;
  toc: TocEntry[];
  title: string;
}): Promise<{ chapters: FlowChapter[]; backMatter: FlowChapter[]; coverImage: string | null; notes: string[] }> {
  const notes: string[] = [];
  const blocks: StoryBlock[] = [];
  const anchors = new Map<string, number>();
  const fileStart = new Map<string, number>();
  const backMatter: FlowChapter[] = [];
  let coverImage: string | null = null;
  let skippedGoodbye = 0;

  const raws: Array<{ id: string; path: string; raw: string }> = [];
  for (const f of o.files) {
    const file = o.getFile(f.path);
    if (file) raws.push({ ...f, raw: await file.async("string") });
  }
  // Pages that hold one picture and no words (Gutenberg adds a full-size
  // copy of every picture at the end, linked from the small one).
  const bigPicture = new Map<string, string>();
  for (const f of raws) {
    if (o.isFixed(f.id)) continue;
    const hrefs = extractImageHrefs(f.raw);
    if (hrefs.length !== 1) continue;
    const words = extractPlainText(f.raw).text.replace(/\bback\b/gi, "").trim();
    if (!words) bigPicture.set(f.path, resolveAgainst(dirOf(f.path), hrefs[0]));
  }
  const usedPictures = new Set<string>();
  for (const f of raws) {
    const dir = dirOf(f.path);
    if (isNeverMissGoodbye(f.raw)) { skippedGoodbye++; continue; }
    const pg = splitGutenbergBoilerplate(f.raw);
    for (const block of pg.blocks) {
      const parsedBlock = extractPlainText(block.html);
      if (parsedBlock.text.trim().length < 60) continue;
      backMatter.push({
        id: `${f.id}-${block.kind}`,
        title: block.kind === "pg-header" ? (parsedBlock.heading || "Project Gutenberg") : "Project Gutenberg License",
        text: parsedBlock.text,
        flow: [],
      });
    }
    const xhtml = pg.rest;
    const hrefs = extractImageHrefs(xhtml);
    const { text, heading } = extractPlainText(xhtml);
    // The cover page: its picture opens the book.
    const coverish = /epub:type\s*=\s*["'][^"']*\bcover\b/i.test(xhtml) || /x-ebookmaker-cover/.test(xhtml) || /(^|\/)(cover|wrap0000)\.x?html?$/i.test(f.path);
    if (!coverImage && hrefs.length === 1 && text.trim().length < 60 && (coverish || (o.coverPath && resolveAgainst(dir, hrefs[0]) === o.coverPath))) {
      const img = await loadImageAsDataUrl(hrefs[0], dir, o.getFile);
      if (img) { coverImage = img.dataUrl; continue; }
    }
    // A full-size copy of a picture already in the story.
    const big = bigPicture.get(f.path);
    if (big && usedPictures.has(big)) continue;
    if (isPublisherBoilerplate(f.path, xhtml)) {
      backMatter.push({ id: f.id, title: heading || "About this edition", text, flow: [] });
      continue;
    }
    fileStart.set(f.path, blocks.length);
    if (o.isFixed(f.id)) {
      // A designed page inside a flowing book: its picture, as a full page.
      hrefs.forEach((h, i) => blocks.push({ t: "img", path: resolveAgainst(dir, h), alt: "", full: true, ...(i === 0 && text.trim() ? { caption: cleanText(text).replace(/\n/g, " ").slice(0, 300) } : {}) }));
      continue;
    }
    const doc = parseHtml(xhtml);
    if (!doc) continue;
    const from = blocks.length;
    fileBlocks(doc, f.path, anchors, blocks, bigPicture);
    for (let i = from; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.t === "img") usedPictures.add(b.path);
    }
  }

  if (!coverImage && o.coverPath) {
    const img = await loadImageAsDataUrl(o.coverPath, "", o.getFile);
    if (img) coverImage = img.dataUrl;
  }

  // ── Where the chapters are ──
  const n = blocks.length;
  const lenAt = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) { const b = blocks[i]; lenAt[i + 1] = lenAt[i] + (b.t === "text" ? b.text.length : 0); }
  const chars = (a: number, b: number) => lenAt[b] - lenAt[a];
  type Start = { at: number; label: string };
  type Candidate = { name: "toc" | "contents" | "headings" | "files"; starts: Start[] };
  const candidates: Candidate[] = [];
  const at = (path: string, frag: string | null) => (frag ? anchors.get(`${path}#${frag}`) : undefined) ?? fileStart.get(path);
  // A heading's full title: the line(s) right after it that finish it
  // ("CHAPTER I" + "Down the Rabbit-Hole").
  const titleAt = (i: number) => {
    const parts: string[] = [];
    let k = i;
    while (k < n && parts.length < 3) {
      const b = blocks[k];
      if (b.t === "head") { parts.push(b.text); k++; continue; }
      if (k > i && b.t === "text" && b.text.length <= 60 && !/[.!?"”’]$/.test(b.text) && !b.text.includes("\n")) { parts.push(b.text); k++; continue; }
      break;
    }
    return parts.join(" · ");
  };
  // 1. The table of contents.
  candidates.push({ name: "toc", starts: o.toc.map(e => ({ at: at(e.path, e.frag), label: e.label })).filter((s): s is Start => s.at != null) });
  // 2. The book's own contents page: a run of links to places further on.
  for (let i = 0; i < n; i++) {
    const b = blocks[i];
    if (b.t !== "text" || !b.links) continue;
    const run: Array<{ target: string; label: string }> = [];
    let j = i;
    while (j < n && blocks[j].t === "text" && (blocks[j] as StoryText).links) { run.push(...(blocks[j] as StoryText).links!); j++; }
    const fwd = run.map(l => ({ at: anchors.get(l.target) ?? fileStart.get(l.target), label: l.label })).filter((s): s is Start => s.at != null && s.at > j);
    let h = i - 1;
    while (h >= 0 && blocks[h].t !== "head" && i - h < 6) h--;
    const headText = h >= 0 && blocks[h].t === "head" ? (blocks[h] as { text: string }).text : "";
    const listsPictures = /illustration|plates|figures|pictures/i.test(headText);
    const chapterish = fwd.filter(s => CHAPTER_LABEL_RE.test(s.label)).length;
    if (fwd.length >= 3 && !listsPictures && (/contents|chapters/i.test(headText) || chapterish * 2 >= fwd.length)) {
      candidates.push({ name: "contents", starts: fwd });
    }
    i = j - 1;
  }
  // 3. Headings, one level at a time.
  for (const level of [1, 2, 3]) {
    const starts: Start[] = [];
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      if (b.t === "head" && b.level === level && !(i > 0 && blocks[i - 1].t === "head" && starts.length > 0 && starts[starts.length - 1].at === i - 1)) starts.push({ at: i, label: titleAt(i) });
    }
    candidates.push({ name: "headings", starts });
  }
  // 4. The files themselves.
  candidates.push({
    name: "files",
    starts: Array.from(fileStart.entries()).map(([path, i]) => {
      const tocLabel = o.toc.find(e => e.path === path && !e.frag)?.label;
      const k = blocks.slice(i, i + 4).findIndex(b => b.t === "head");
      return { at: i, label: tocLabel ?? (k >= 0 ? titleAt(i + k) : "") };
    }),
  });

  const GOOD = 300;
  const judge = (c: Candidate) => {
    const starts = c.starts.filter(s => s.at < n).sort((a, b) => a.at - b.at).filter((s, k, all) => k === 0 || s.at !== all[k - 1].at);
    const lens = starts.map((s, k) => chars(s.at, starts[k + 1]?.at ?? n));
    const first = lens.findIndex(l => l >= GOOD);
    if (first < 0) return { ok: false, good: 0, avg: 0, starts };
    const rest = lens.slice(first);
    const good = rest.filter(l => l >= GOOD).length;
    const goodChars = rest.filter(l => l >= GOOD).reduce((a, b) => a + b, 0);
    const tiny = rest.filter(l => l < 80).length;
    const total = chars(starts[first].at, n);
    const ok = good >= 2 && tiny <= rest.length * 0.5 && total > 0 && goodChars / total >= 0.7;
    return { ok, good, avg: goodChars / Math.max(1, good), starts };
  };
  const order = ["toc", "contents", "headings", "files"];
  const judged = candidates.map(c => ({ c, j: judge(c) })).filter(x => x.j.ok);
  const roomy = judged.filter(x => x.j.avg >= 1500);
  const pool = roomy.length > 0 ? roomy : judged;
  pool.sort((a, b) => (b.j.good - a.j.good) || (order.indexOf(a.c.name) - order.indexOf(b.c.name)));
  const chosen = pool[0] ?? null;

  // ── Sections: front matter dropped, lists dropped, notes moved back ──
  type Section = { at: number; end: number; label: string };
  const sections: Section[] = [];
  // A chapter's title drawn as a picture just before its start marker
  // (Gutenberg's Just So Stories) belongs to that chapter.
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const titleArtStart = (at: number, label: string) => {
    const want = norm(chapterTitle(label).split(" · ").pop() ?? label);
    let k = at;
    while (want && k > 0 && blocks[k - 1].t === "img") {
      const name = norm((blocks[k - 1] as StoryImg).caption ?? (blocks[k - 1] as StoryImg).alt);
      if (name && (name.includes(want) || want.includes(name))) { k--; continue; }
      break;
    }
    return k;
  };
  const sectionText = (a: number, b: number) => blocks.slice(a, b).map(x => (x.t === "text" ? x.text : "")).join("\n");
  if (chosen) {
    const s = chosen.j.starts.map(x => ({ at: titleArtStart(x.at, x.label), label: x.label }));
    const raw = s.map((x, k) => ({ at: x.at, end: s[k + 1]?.at ?? n, label: x.label }));
    // Title page, credits and copyright before the story are not a chapter.
    const frontMatter = (x: { at: number; end: number }) => chars(x.at, x.end) < 2500 && FRONT_MATTER_RE.test(sectionText(x.at, x.end));
    const first = raw.findIndex(x => chars(x.at, x.end) >= GOOD && !NAV_SECTION_RE.test(x.label) && !BACK_SECTION_RE.test(x.label) && !frontMatter(x));
    for (const x of raw.slice(Math.max(0, first))) {
      if (NAV_SECTION_RE.test(x.label)) continue;
      const last = sections[sections.length - 1];
      // A part title page, a short line on its own, an epigraph or a
      // dedication joins the next section.
      if (last && (chars(last.at, last.end) < GOOD || /^\s*(epigraph|dedication|half[- ]?title)\s*$/i.test(last.label) || (sections.length === 1 && norm(last.label) === norm(o.title) && chars(last.at, last.end) < 1500) || (/^\s*(book|part|volume)\b/i.test(last.label) && chars(last.at, last.end) < 1500)) && !BACK_SECTION_RE.test(last.label)) { last.end = x.end; last.label = x.label; continue; }
      sections.push({ ...x });
    }
    const tail = sections[sections.length - 1];
    if (sections.length > 1 && tail && chars(tail.at, tail.end) < GOOD && !BACK_SECTION_RE.test(tail.label)) {
      sections[sections.length - 2].end = tail.end;
      sections.pop();
    }
    notes.push(`Found ${sections.filter(x => !BACK_SECTION_RE.test(x.label)).length} chapters from ${chosen.c.name === "toc" ? "the table of contents" : chosen.c.name === "contents" ? "the book's contents page" : chosen.c.name === "headings" ? "its headings" : "its files"}.`);
  } else {
    // One story: it starts at the first real paragraph, with the pictures
    // and short lines (a dedication) right before it, back to the first
    // front-matter line or heading.
    const prose = (b: StoryBlock) => b.t === "text" && b.text.length >= 25 && /[a-z]/.test(b.text) && /[.!?]/.test(b.text) && !FRONT_MATTER_RE.test(b.text);
    let start = blocks.findIndex(prose);
    if (start < 0) start = 0;
    while (start > 0) {
      const b = blocks[start - 1];
      if (b.t === "img" || (b.t === "text" && !FRONT_MATTER_RE.test(b.text) && !NAV_SECTION_RE.test(b.text))) { start--; continue; }
      break;
    }
    let end = n;
    for (let i = start; i < n; i++) {
      const b = blocks[i];
      if (b.t === "head" && (BACK_SECTION_RE.test(b.text) || NAV_SECTION_RE.test(b.text))) { end = i; break; }
    }
    sections.push({ at: start, end, label: o.title });
    if (end < n) {
      const label = (blocks[end] as { text: string }).text;
      if (BACK_SECTION_RE.test(label)) sections.push({ at: end, end: n, label });
    }
    notes.push("Kept as one story (the book has no chapters of its own).");
  }

  // ── Pictures ──
  const loaded = new Map<string, string | null>();
  let unreadable = 0;
  const picture = async (b: StoryImg): Promise<string | null> => {
    if (loaded.has(b.path)) return null; // the same picture again
    if (o.coverPath && b.path === o.coverPath) { loaded.set(b.path, null); return null; }
    const img = await loadImageAsDataUrl(b.path, "", o.getFile);
    if (!img) { unreadable++; loaded.set(b.path, null); return null; }
    // Ornaments and dingbats are not pictures.
    if (!b.full && img.width > 0 && img.height > 0 && img.width * img.height < 160 * 160) { loaded.set(b.path, null); return null; }
    if (coverImage && img.dataUrl === coverImage) { loaded.set(b.path, null); return null; }
    loaded.set(b.path, img.dataUrl);
    return img.dataUrl;
  };
  const toFlow = async (a: number, b: number, label: string): Promise<FlowItem[]> => {
    const titleName = norm(chapterTitle(label).split(" · ").pop() ?? label);
    let i = a;
    // The section's own title lines and a chapter title drawn as a picture.
    // Title art that names the chapter (Just So Stories) is kept, first.
    const titleArt: StoryImg[] = [];
    while (i < b) {
      const x = blocks[i];
      if (x.t === "head") { i++; continue; }
      if (x.t === "img" && /^(chapter|ch\.)\b/i.test(x.alt)) { i++; continue; }
      if (x.t === "img" && titleName) {
        const name = norm(x.caption ?? x.alt);
        if (name && (name.includes(titleName) || titleName.includes(name))) { titleArt.push(x); i++; continue; }
      }
      if (i > a && x.t === "text" && x.text.length <= 60 && !/[.!?"”’]$/.test(x.text) && !x.text.includes("\n") && (blocks[i - 1].t === "head" || blocks[i - 1].t === "img")) { i++; continue; }
      break;
    }
    const flow: FlowItem[] = [];
    for (const art of titleArt) {
      const url = await picture(art);
      if (url) flow.push({ kind: "img", url });
    }
    let text = "";
    const pushText = () => { if (text.trim()) flow.push({ kind: "text", text: text.trim() }); text = ""; };
    for (; i < b; i++) {
      const x = blocks[i];
      if (x.t === "text" || x.t === "head") { text += (text ? "\n\n" : "") + x.text; continue; }
      if (x.t === "img" && /^(chapter|ch\.)\b/i.test(x.alt)) continue;
      const url = await picture(x);
      if (!url) continue;
      pushText();
      const caption = x.caption && !(titleName && norm(x.caption) === titleName) ? x.caption : undefined;
      flow.push({ kind: "img", url, ...(caption ? { caption } : {}), ...(x.full ? { full: true } : {}) });
    }
    pushText();
    return flow;
  };
  const chapters: FlowChapter[] = [];
  let k = 0;
  const textOf = (flow: FlowItem[]) => flow.filter((f): f is { kind: "text"; text: string } => f.kind === "text").map(f => f.text).join("\n\n");
  for (const s of sections) {
    const flow = await toFlow(s.at, s.end, s.label);
    const text = textOf(flow);
    if (!text && !flow.some(f => f.kind === "img")) continue;
    const label = chapterTitle(s.label || "") || `Chapter ${k + 1}`;
    if (BACK_SECTION_RE.test(s.label)) { backMatter.push({ id: `back-${k}`, title: label, text, flow: [] }); continue; }
    // One very long section with no chapters of its own (Burke's
    // Reflections is a single 900-page letter) is cut into parts at
    // paragraph breaks, so Chapters & Pages can jump around it (Rick's
    // Build 39 H4: "Chapter 2" was the whole book).
    if (text.length > LONG_SECTION_CHARS) {
      const parts = splitFlowIntoParts(flow, PART_CHARS);
      parts.forEach((part, n) => chapters.push({ id: `ch-${++k}`, title: `Part ${n + 1} · ${label}`, text: textOf(part), flow: part }));
      notes.push(`"${label}" has no chapters of its own, so it was split into ${parts.length} parts for the Chapters & Pages menu.`);
      continue;
    }
    chapters.push({ id: `ch-${++k}`, title: label, text, flow });
  }
  if (unreadable > 0) notes.push(`Warning: ${unreadable} picture${unreadable === 1 ? "" : "s"} in this book couldn't be read and ${unreadable === 1 ? "is" : "are"} missing.`);
  const pics = Array.from(loaded.values()).filter(Boolean).length;
  if (pics > 0) notes.push(`Kept ${pics} picture${pics === 1 ? "" : "s"} in story order, each on its own page next to its words.`);
  if (skippedGoodbye > 0) notes.push("Skipped the book's own NeverMiss goodbye page (NeverMiss adds its closing page once, at the end).");
  return { chapters, backMatter, coverImage, notes };
}

const LONG_SECTION_CHARS = 90_000;
const PART_CHARS = 45_000;
const textLen = (flow: FlowItem[]) => flow.reduce((n, f) => n + (f.kind === "text" ? f.text.length : 0), 0);
/** A long flow cut into parts of about `target` characters, only at
 *  paragraph breaks; pictures stay with the words around them. */
function splitFlowIntoParts(flow: FlowItem[], target: number): FlowItem[][] {
  const parts: FlowItem[][] = [];
  let cur: FlowItem[] = [];
  let size = 0;
  for (const item of flow) {
    if (item.kind !== "text") { cur.push(item); continue; }
    let buf = "";
    for (const para of item.text.split("\n\n")) {
      if (size + buf.length + para.length > target && size + buf.length > target * 0.5) {
        if (buf) cur.push({ kind: "text", text: buf });
        parts.push(cur);
        cur = []; size = 0; buf = "";
      }
      buf += (buf ? "\n\n" : "") + para;
    }
    if (buf) { cur.push({ kind: "text", text: buf }); size += buf.length; }
  }
  if (cur.length) parts.push(cur);
  // A short tail joins the part before it.
  if (parts.length > 1 && textLen(parts[parts.length - 1]) < target * 0.35) {
    const tail = parts.pop()!;
    parts[parts.length - 1].push(...tail);
  }
  return parts;
}

/** Pages for a chapter with pictures (Rick, Oct 2026, The Tale of Mr.
 *  Jeremy Fisher). Each picture gets a page of its own facing the words
 *  that follow it in the story. Pictures in a row share those words
 *  paragraph by paragraph; pictures with no words left share a spread,
 *  one on each page. */
function paginateFlow(flow: FlowItem[], chapterTitle: string, chapterIndex: number): BookPage[] {
  const label = formatChapterLabel(chapterTitle, chapterIndex);
  const pages: BookPage[] = [];
  let headed = false;
  const textPages = (text: string): BookPage[] => {
    const out = paginateChapter(text, chapterTitle, chapterIndex);
    if (headed && out[0]) out[0] = { ...out[0], leftEmoji: "", leftChapter: null };
    if (out.length > 0) headed = true;
    return out;
  };
  type Pic = { url: string; caption?: string };
  // Captions ride along with their pictures (only when a picture has one).
  const withPics = (pg: BookPage, pics: Pic[]): BookPage => ({
    ...pg,
    images: pics.map(p => p.url),
    ...(pics.some(p => p.caption) ? { imageCaptions: pics.map(p => p.caption ?? "") } : {}),
  });
  const picturesOnly = (pics: Pic[]): BookPage => {
    const pg: BookPage = withPics({
      leftEmoji: headed ? "" : "📖", leftChapter: headed ? null : label,
      leftBody: "", rightBody: "", rightIsTitle: false, cue: "", nanaPrompt: "",
    }, pics);
    headed = true;
    return pg;
  };
  let pending: Pic[] = [];
  const pairUp = (pics: Pic[]) => { for (let i = 0; i < pics.length; i += 2) pages.push(picturesOnly(pics.slice(i, i + 2))); };
  for (const item of flow) {
    if (item.kind === "img" && item.full) {
      // A designed full page (a fixed-layout page inside a flowing book).
      pairUp(pending);
      pending = [];
      pages.push({ imageUrl: item.url, leftBody: "", rightBody: "", rightIsTitle: false, ...(item.caption ? { imageCaption: item.caption } : {}) });
      continue;
    }
    if (item.kind === "img") { pending.push({ url: item.url, caption: item.caption }); continue; }
    if (pending.length === 0) { pages.push(...textPages(item.text)); continue; }
    // The words to share: whole paragraphs, or sentences when there are
    // more pictures than paragraphs.
    const paras = item.text.split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
    const units = paras.length >= pending.length
      ? paras.map((s): Sentence => ({ s, brk: 2 }))
      : splitIntoSentences(item.text);
    // Still more pictures than words to share: the earliest pictures share
    // spreads in pairs (never one picture opposite an empty page) and the
    // words follow them.
    let wordless = Math.max(0, pending.length - units.length);
    if (wordless % 2 === 1) wordless++;
    pairUp(pending.slice(0, wordless));
    const withWords = pending.slice(wordless);
    pending = [];
    if (withWords.length === 0) { pages.push(...textPages(item.text)); continue; }
    const groups = splitUnits(units, withWords.length);
    withWords.forEach((pic, j) => {
      const tp = textPages(joinUnits(groups[j] ?? []));
      if (tp.length === 0) { pages.push(picturesOnly([pic])); return; }
      tp[0] = withPics(tp[0], [pic]);
      pages.push(...tp);
    });
  }
  pairUp(pending);
  return pages;
}

/** `units` (paragraphs or sentences) in `k` runs of similar length, in
 *  order, at least one each (the caller makes sure there are `k`). */
function splitUnits(units: Sentence[], k: number): Sentence[][] {
  if (k <= 1) return [units];
  const out: Sentence[][] = [];
  let i = 0;
  let left = units.reduce((n, u) => n + u.s.length, 0);
  for (let g = 0; g < k; g++) {
    const groupsLeft = k - g;
    if (groupsLeft === 1) { out.push(units.slice(i)); break; }
    const target = left / groupsLeft;
    const grp = [units[i]];
    let size = units[i].s.length;
    i++;
    while (i < units.length - (groupsLeft - 1) && size + units[i].s.length / 2 <= target) { size += units[i].s.length; grp.push(units[i]); i++; }
    left -= size;
    out.push(grp);
  }
  return out;
}

/** Back to text: a blank line before a paragraph, a line break where the
 *  source had one. */
function joinUnits(units: Sentence[]): string {
  return units.map((u, i) => (i === 0 ? "" : u.brk === 2 ? "\n\n" : u.brk === 1 ? "\n" : " ") + u.s).join("");
}

/** A NeverMiss goodbye page made for the EPUB (NeverMiss adds its own). */
function isNeverMissGoodbye(xhtml: string): boolean {
  return /nevermiss\.family/i.test(xhtml) && /(goodbye|never miss a story|enjoyed your nevermiss story)/i.test(xhtml);
}

/** An href from a file in `dir`, as a path inside the EPUB. */
function resolveAgainst(dir: string, href: string): string {
  const cleaned = href.split("#")[0].split("?")[0];
  const parts = (cleaned.startsWith("/") ? cleaned.slice(1) : `${dir}/${cleaned}`).split("/");
  const stack: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") { stack.pop(); continue; }
    stack.push(p);
  }
  return stack.join("/");
}

function stripInner(s: string): string {
  return s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&hellip;/g, "…")
    .replace(/&rsquo;/g, "'")
    .replace(/&lsquo;/g, "'")
    .replace(/&rdquo;/g, "”")
    .replace(/&ldquo;/g, "“")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

/**
 * Turn a chapter's plain text into a list of BookPage entries. These are
 * only storage chunks: the iPad cuts the pages you see from the measured
 * text (Rick's Pagination Spec). Each chunk packs roughly
 * TARGET_CHARS_PER_SPREAD characters split into two halves at a sentence
 * boundary. Paragraphs are kept: a blank line between paragraphs inside a
 * half, and `leftPara` / `rightPara` when a half opens one. First page of
 * a chapter carries the chapter heading in `leftChapter`.
 */
function paginateChapter(text: string, chapterTitle: string, chapterIndex: number, labelOverride?: string): BookPage[] {
  const sentences = splitIntoSentences(text);
  if (sentences.length === 0) return [];
  const pages: BookPage[] = [];
  let cursor = 0;
  let firstOfChapter = true;
  while (cursor < sentences.length) {
    const start = cursor;
    let length = 0;
    while (cursor < sentences.length && length + sentences[cursor].s.length + 1 < TARGET_CHARS_PER_SPREAD) {
      length += sentences[cursor].s.length + 1;
      cursor++;
    }
    if (cursor === start) cursor++;
    const group = sentences.slice(start, cursor);
    const half = pickHalfSplit(group);
    pages.push({
      leftEmoji: firstOfChapter ? "📖" : "",
      leftChapter: firstOfChapter ? (labelOverride ?? formatChapterLabel(chapterTitle, chapterIndex)) : null,
      leftBody: half.left,
      rightBody: half.right,
      ...(half.leftPara ? { leftPara: true } : {}),
      ...(half.rightPara ? { rightPara: true } : {}),
      rightIsTitle: false,
      cue: "",
      nanaPrompt: "",
    });
    firstOfChapter = false;
  }
  return pages;
}

/** Heading for a moved boilerplate section, e.g. "About this book · Imprint". */
function backMatterLabel(title: string): string {
  if (title.trim() === ABOUT_THIS_BOOK) return ABOUT_THIS_BOOK;
  return `About this book · ${title.trim() || "About this edition"}`;
}

const ABOUT_THIS_BOOK = "About This Book";
const SE_PUBLISHING_PAGE = /^(imprint|colophon|uncopyright)$/i;

/**
 * Rick's "About This Book" page for a Standard Ebooks import (Oct 11 2026
 * guide), filled from the book's own details: its OPF (contributors and
 * their roles, sources, the SE page, the rights statement) and its
 * colophon (original publication year, cover painting). Lines whose
 * detail is missing are left out. Null for other publishers; `review`
 * when the rights wording isn't the usual US public domain + CC0, so
 * nothing is condensed automatically.
 */
function standardEbooksAbout(
  opfDoc: Document, title: string, author: string, backMatter: { title: string; text: string }[],
): { text: string } | { review: string } | null {
  const identifier = getByLocal(opfDoc, "identifier").map(e => (e.textContent ?? "").trim()).find(t => /standardebooks\.org/i.test(t)) ?? "";
  const publisher = findTagText(opfDoc, "publisher", "dc") ?? "";
  if (!/standard ebooks/i.test(publisher) && !identifier) return null;
  const rights = (findTagText(opfDoc, "rights", "dc") ?? "").replace(/\s+/g, " ");
  const uncopyright = (backMatter.find(b => /^uncopyright$/i.test(b.title.trim()))?.text ?? "").replace(/\s+/g, " ");
  if (!standardRights(rights) || (uncopyright && !standardRights(uncopyright))) return { review: RIGHTS_REVIEW };
  const colophon = (backMatter.find(b => /^colophon$/i.test(b.title.trim()))?.text ?? "").replace(/\s+/g, " ");
  const facts = colophonFacts(colophon);

  // People, by their MARC roles: producers for Standard Ebooks,
  // transcribers, and the cover artist.
  const roles = new Map<string, string[]>();
  for (const m of getByLocal(opfDoc, "meta")) {
    if (m.getAttribute("property") !== "role") continue;
    const id = (m.getAttribute("refines") ?? "").replace(/^#/, "");
    roles.set(id, [...(roles.get(id) ?? []), (m.textContent ?? "").trim()]);
  }
  const producers: string[] = [], transcribers: string[] = [], artists: string[] = [];
  for (const c of getByLocal(opfDoc, "contributor")) {
    const name = (c.textContent ?? "").trim();
    const r = roles.get(c.getAttribute("id") ?? "") ?? [];
    if (!name) continue;
    if (r.includes("trc")) transcribers.push(name);
    else if (r.includes("art")) artists.push(name);
    else if (r.some(x => ["bkp", "pfr", "edt", "ann", "trl"].includes(x))) producers.push(name);
  }
  const sources = getByLocal(opfDoc, "source").map(e => (e.textContent ?? "").trim());
  const sourceName = sources.some(s => /gutenberg/i.test(s)) ? "Project Gutenberg"
    : sources.some(s => /wikisource/i.test(s)) ? "Wikisource"
    : sources.some(s => /fadedpage/i.test(s)) ? "Faded Page" : facts.sourceName;
  return {
    text: buildAboutText({
      title, author,
      year: facts.year,
      producers: producers.length ? producers : facts.producers,
      transcribers: transcribers.length ? transcribers : facts.transcribers,
      sourceName,
      cover: facts.cover || nameList(artists),
      link: identifier.replace(/^url:/i, "") || facts.link,
    }),
  };
}

/**
 * The same page for a book already in the library (the editor's
 * "Condense publishing pages"), from its stored Colophon, Uncopyright and
 * Imprint text alone. Null when they aren't Standard Ebooks pages;
 * `review` when the rights wording isn't the usual one.
 */
export function aboutFromStoredSections(
  title: string, author: string, s: { colophon: string; uncopyright: string; imprint: string },
): { text: string } | { review: string } | null {
  const colophon = s.colophon.replace(/\s+/g, " ");
  const rights = (s.uncopyright || s.imprint).replace(/\s+/g, " ");
  if (!/standard ebooks/i.test(`${colophon} ${s.imprint} ${s.uncopyright}`)) return null;
  if (!standardRights(rights)) return { review: RIGHTS_REVIEW };
  const facts = colophonFacts(colophon);
  return { text: buildAboutText({ title, author, ...facts }) };
}

const RIGHTS_REVIEW = "This Standard Ebooks book's rights statement isn't the usual US public domain and CC0 dedication.";
function standardRights(t: string): boolean {
  return /CC0/.test(t) && /public domain/i.test(t) && /United States/i.test(t);
}
function nameList(a: string[]): string {
  return a.length <= 1 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`;
}
function splitNames(s: string): string[] {
  return s.split(/,\s*(?:and\s+)?|\s+and\s+/).map(x => x.trim()).filter(Boolean);
}

/** What a Standard Ebooks colophon says about the book, e.g. "The Tower
 *  Treasure was published in 1927 by Franklin W. Dixon. This ebook was
 *  produced for Standard Ebooks by Howard G. Cornett, and is based on a
 *  transcription produced in 2023 by Greg Weeks, Mary Meehan, and
 *  Distributed Proofreaders for Project Gutenberg and on digital scans
 *  from Google Books. The cover page is adapted from The Tower Treasure,
 *  a painting completed in 1927 by Walter S. Rogers. …" */
function colophonFacts(colophon: string): {
  year: string; producers: string[]; transcribers: string[]; sourceName: string; cover: string; link: string;
} {
  // "was published in 1927", "short stories published between 1901 and
  // 1913" (a collection).
  const pub = colophon.match(/\bpublished (?:in|between) (\d{4})(?: and (\d{4}))?/i);
  const year = pub ? (pub[2] ? `${pub[1]} to ${pub[2]}` : pub[1]) : "";
  // Names end at ", and is based on" or at the end of the sentence (not
  // at an initial: "Howard G. Cornett").
  const prod = colophon.match(/produced for Standard Ebooks by (.+?),? and is based on/i)
    ?? colophon.match(/produced for Standard Ebooks by (.+?)(?<!\b[A-Z])\.(?= [A-Z]|$)/i);
  // "a transcription produced in 2023 by …", "transcriptions produced
  // between 1996 and 2014 by …".
  const trc = colophon.match(/transcriptions? produced (?:in \d{4}|between \d{4} and \d{4}|[a-z ]+?) by (.+?) for (.+?)(?= and on | and is |(?<!\b[A-Z])\.(?= [A-Z])|\.$)/i);
  const art = colophon.match(/cover page is adapted from (.+?), an? ([a-z ]+?) (?:completed |painted |made |created |drawn |taken )?(?:in |circa |around |about |between )?(?:(\d{4})[^ ]* )?(?:and \d{4} )?by (.+?)\.(?= The cover| This edition|$)/i);
  const link = colophon.match(/standardebooks\.org\/ebooks\/[\w-]+(?:\/[\w-]+)*/i);
  return {
    year,
    producers: prod ? splitNames(prod[1]) : [],
    transcribers: trc ? splitNames(trc[1]) : [],
    sourceName: trc ? trc[2].trim() : "",
    cover: art ? `${art[4].trim()}, ${art[1].trim()}${art[3] ? ` (${art[3]})` : ""}` : "",
    link: link ? link[0] : "",
  };
}

/** Rick's template, line by line; lines whose detail is missing are left
 *  out. Paragraphs: title, credits, rights, the note. */
function buildAboutText(f: {
  title: string; author: string; year: string; producers: string[]; transcribers: string[]; sourceName: string; cover: string; link: string;
}): string {
  const credits = [
    f.producers.length ? `${nameList(f.producers)} (Standard Ebooks)` : "",
    f.transcribers.length ? `${nameList(f.transcribers)}${f.sourceName ? ` (${f.sourceName})` : ""}` : "",
  ].filter(Boolean).join("; ");
  // Shown, not tapped: without "https://" it reads more easily.
  const link = f.link.replace(/^https?:\/\//i, "");
  const lines = [
    f.title,
    `By ${f.author}${f.year ? ` - Originally published ${f.year}` : ""}`,
    "",
    "Source edition: Standard Ebooks.",
    credits ? `Edition and transcription credits: ${credits}.` : null,
    f.cover ? `Cover artwork: ${f.cover}.` : null,
    link ? `Source: ${link}` : null,
    "",
    "The original text and artwork are believed to be public domain in the United States. Standard Ebooks' contributions are dedicated under CC0 1.0. Copyright status may differ in other countries.",
    "",
    "Publishing notes have been condensed for NeverMiss; the story is unchanged.",
  ];
  const blocks: string[][] = [[]];
  for (const l of lines) { if (l === "") blocks.push([]); else if (l) blocks[blocks.length - 1].push(l); }
  return blocks.filter(b => b.length).map(b => b.join("\n")).join("\n\n");
}

// Standard Ebooks ships imprint.xhtml at the front (colophon and
// uncopyright already sit at the back); other publishers mark the same
// pages with these epub:type values on the <body> or <section>.
const BOILERPLATE_FILES = /(^|\/)(imprint|colophon|uncopyright)\.x?html?$/i;
const BOILERPLATE_EPUB_TYPES = new Set(["imprint", "colophon", "copyright-page"]);
function isPublisherBoilerplate(path: string, xhtml: string): boolean {
  if (BOILERPLATE_FILES.test(path)) return true;
  const re = /<(?:body|section)\b[^>]*\bepub:type\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xhtml)) !== null) {
    if (m[1].split(/\s+/).some(t => BOILERPLATE_EPUB_TYPES.has(t.toLowerCase()))) return true;
  }
  return false;
}

// Project Gutenberg EPUBs (ebookmaker) wrap the opening licence notice
// in <header id="pg-header"> inside the same file as the story, and the
// closing licence in <footer id="pg-footer">. Cut those blocks out so
// the story file starts on the story.
function splitGutenbergBoilerplate(xhtml: string): { rest: string; blocks: Array<{ kind: "pg-header" | "pg-footer"; html: string }> } {
  const blocks: Array<{ kind: "pg-header" | "pg-footer"; html: string }> = [];
  const re = /<(header|footer|section)\b[^>]*\bid\s*=\s*["'](pg-header|pg-footer)["'][^>]*>[\s\S]*?<\/\1\s*>/gi;
  const rest = xhtml.replace(re, (whole, _tag: string, kind: string) => {
    blocks.push({ kind: kind.toLowerCase() as "pg-header" | "pg-footer", html: whole });
    return "";
  });
  return { rest, blocks };
}

function formatChapterLabel(rawTitle: string, chapterIndex: number): string {
  const cleaned = rawTitle.trim();
  if (/^chapter\s/i.test(cleaned)) return cleaned;
  if (cleaned) return `Chapter ${chapterIndex + 1} · ${cleaned}`;
  return `Chapter ${chapterIndex + 1}`;
}

/** A sentence and what comes before it: 2 = a new paragraph, 1 = a line
 *  break (a <br> in the source, e.g. verse), 0 = a space. */
interface Sentence { s: string; brk: 0 | 1 | 2 }

function splitIntoSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    if (!para.trim()) continue;
    const parts: Sentence[] = [];
    let last = 0;
    let brk: 0 | 1 = 0;
    // Split on sentence-ending punctuation followed by whitespace + capital.
    const re = /([.!?])(\s+)(?=[A-Z"'"'"(\[])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(para)) !== null) {
      const s = para.slice(last, m.index + 1).trim();
      if (s) parts.push({ s, brk });
      brk = m[2].includes("\n") ? 1 : 0;
      last = m.index + m[0].length;
    }
    const tail = para.slice(last).trim();
    if (tail) parts.push({ s: tail, brk });
    // If no sentence breaks were found in a long paragraph, chunk on
    // word boundaries so we don't produce one enormous "sentence".
    const chunks = parts.length === 0 || (parts.length === 1 && parts[0].s.length > TARGET_CHARS_PER_SPREAD * 2)
      ? chunkByWords(para.trim(), TARGET_CHARS_PER_SPREAD).map((s): Sentence => ({ s, brk: 0 }))
      : parts;
    chunks.forEach((c, i) => out.push(i === 0 ? { s: c.s, brk: 2 } : c));
  }
  return out;
}

function chunkByWords(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur.length + w.length + 1 > maxChars) {
      if (cur) out.push(cur);
      cur = w;
    } else {
      cur += (cur ? " " : "") + w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Join sentences back into text: blank line before a paragraph,
 *  newline before a line break, otherwise a space. */
function joinSentences(list: Sentence[]): string {
  return list.map((x, i) => (i === 0 ? "" : x.brk === 2 ? "\n\n" : x.brk === 1 ? "\n" : " ") + x.s).join("");
}

/** Split a chunk into left and right halves at the sentence boundary
 *  nearest the middle; a single sentence splits at the middle space. */
function pickHalfSplit(group: Sentence[]): { left: string; right: string; leftPara: boolean; rightPara: boolean } {
  const leftPara = group[0]?.brk === 2;
  if (group.length === 1) {
    const s = group[0].s;
    const midSpace = s.lastIndexOf(" ", Math.floor(s.length / 2));
    if (midSpace > 0) return { left: s.slice(0, midSpace).trim(), right: s.slice(midSpace).trim(), leftPara, rightPara: false };
    return { left: s, right: "", leftPara, rightPara: false };
  }
  const total = group.reduce((n, x) => n + x.s.length + 1, 0);
  let best = 1;
  let bestDiff = Infinity;
  let acc = 0;
  for (let k = 1; k < group.length; k++) {
    acc += group[k - 1].s.length + 1;
    const diff = Math.abs(acc - total / 2);
    if (diff < bestDiff) { bestDiff = diff; best = k; }
  }
  return {
    left: joinSentences(group.slice(0, best)),
    right: joinSentences(group.slice(best)),
    leftPara,
    rightPara: group[best].brk === 2,
  };
}

function firstSentence(text: string, maxLen: number): string {
  const m = text.match(/^[^.!?]{1,240}[.!?]/);
  const s = (m ? m[0] : text.slice(0, maxLen)).trim();
  return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || `book-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Extract every `<img src="...">` href from an XHTML chapter body,
 * in document order. Case-insensitive, tolerant of self-closing and
 * xhtml-style tags. Rick's Build 32 review #A-7.
 */
function extractImageHrefs(xhtml: string): string[] {
  const out: string[] = [];
  // <img src> and SVG <image href> / <image xlink:href> (fixed-layout
  // picture books often wrap each page picture in an <svg>), in order.
  const re = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*>|<(?:svg:)?image\b[^>]*?\b(?:xlink:)?href\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xhtml)) !== null) {
    const href = m[1] ?? m[2];
    if (href && !href.startsWith("data:") && !out.includes(href)) out.push(href);
  }
  return out;
}

/**
 * Resolve an image href against a chapter's directory, pull its bytes
 * from the zip, and encode as a data: URL. Silent failure returns
 * null so a broken image reference doesn't kill the whole import.
 */
async function loadImageAsDataUrl(
  href: string,
  chapterDir: string,
  getFile: (path: string) => ZipEntry | null,
  opts: { trimBorders?: boolean; onTrimmed?: () => void } = {},
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  const cleaned = href.split("#")[0].split("?")[0];
  if (!cleaned) return null;
  // Resolve relative path against chapter directory. Handles ../ segments.
  const parts = (cleaned.startsWith("/") ? cleaned.slice(1) : `${chapterDir}/${cleaned}`).split("/");
  const stack: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === "..") { stack.pop(); continue; }
    stack.push(p);
  }
  const resolved = stack.join("/");
  const file = getFile(resolved);
  if (!file) return null;
  const ext = resolved.split(".").pop()?.toLowerCase() ?? "";
  const mimeMap: Record<string, string> = {
    png:  "image/png",
    jpg:  "image/jpeg",
    jpeg: "image/jpeg",
    gif:  "image/gif",
    webp: "image/webp",
    svg:  "image/svg+xml",
  };
  const mime = mimeMap[ext];
  if (!mime) return null; // skip unknown/unrenderable formats
  try {
    const bytes = await file.async("uint8array");
    // Rick's Sep 30 feedback: 28-page fixed-layout books blew past
    // the ~10MB nginx body cap. Real fix: compress every image
    // client-side before base64 encoding. Target ~1600px longest edge
    // + 82% JPEG quality — a typical 3MB PNG shrinks to 200-350KB, an
    // 8MB JPEG to 300-500KB. SVG stays vector (never rasterized).
    // GIF stays as-is (rasterizing loses animation). The 1.5MB skip
    // cap goes away because compression handles the pathological case.
    let outBytes = bytes;
    let outMime = mime;
    let width = 0, height = 0;
    if (mime !== "image/svg+xml" && mime !== "image/gif") {
      const compressed = await compressImage(bytes, mime, 1600, 0.82, { trimBorders: opts.trimBorders });
      if (compressed) {
        outBytes = compressed.bytes;
        outMime = compressed.mime;
        width = compressed.width;
        height = compressed.height;
        if (compressed.trimmed) opts.onTrimmed?.();
      } else if (bytes.byteLength > 800 * 1024) {
        // Compression pipeline failed (canvas / decode error). If the
        // raw image is genuinely huge, drop it rather than balloon
        // the payload. Small images still ride through as-is.
        return null;
      }
    }
    return { dataUrl: bytesToDataUrl(outBytes, outMime), width, height };
  } catch {
    return null;
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  // Base64 encode manually (btoa handles ASCII only; convert via chunks).
  let binary = "";
  const chunkSize = 8192;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunkSize)));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

// ─── Picture-book border trimming ────────────────────────────────────
// Many picture-book EPUB pages are photos/scans of an open book with
// paper margins baked in, so the reader shows the art small. Rows and
// columns are peeled off each edge while they are (almost) all paper,
// keeping a thin margin and never cutting deep into a side. Paper is
// near-white, or the light colour the picture's edges share: cream or
// yellowed scans had nothing trimmed (Rick's Build 39 D4).
const TRIM_NEAR_WHITE = 235;          // r, g and b all >= this
const TRIM_PAPER_MIN = 175;           // a paper colour has every channel >= this
const TRIM_PAPER_TOLERANCE = 22;      // per channel, around the paper colour
const TRIM_LINE_WHITE_SHARE = 0.98;   // a row/column this white is border
const TRIM_KEEP_MARGIN = 0.01;        // margin kept around the content
const TRIM_MAX_PER_SIDE = 0.35;       // never trim more than this per side
const TRIM_ANALYSIS_MAX_PX = 1000;    // borders are found on a downscaled copy
const TRIM_MIN_RESULT_PX = 120;
const TRIM_MIN_RESULT_AREA = 0.2;     // skip if less than this share would remain
const TRIM_MIN_GAIN = 0.02;           // skip if under 2% would be removed

type Drawable = ImageBitmap | HTMLImageElement;
interface CropBox { sx: number; sy: number; sw: number; sh: number }

function makeCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  return typeof OffscreenCanvas !== "undefined"
    ? new OffscreenCanvas(w, h)
    : Object.assign(document.createElement("canvas"), { width: w, height: h });
}

/** Source-pixel crop that removes near-white borders, or null when the
 *  image has no meaningful border (or trimming would leave too little). */
function findTrimBox(img: Drawable, srcW: number, srcH: number): CropBox | null {
  const scale = Math.min(1, TRIM_ANALYSIS_MAX_PX / Math.max(srcW, srcH));
  const aw = Math.max(1, Math.round(srcW * scale));
  const ah = Math.max(1, Math.round(srcH * scale));
  const canvas = makeCanvas(aw, ah);
  const ctx = (canvas as OffscreenCanvas).getContext("2d") as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) return null;
  // Transparent margins count as white.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, aw, ah);
  ctx.drawImage(img as CanvasImageSource, 0, 0, aw, ah);
  const data = ctx.getImageData(0, 0, aw, ah).data;
  // The paper colour: the median of the outermost ring of pixels, when it
  // is light enough to be paper rather than art running to the edge.
  const ring: number[][] = [[], [], []];
  const sample = (x: number, y: number) => { const i = (y * aw + x) * 4; for (let c = 0; c < 3; c++) ring[c].push(data[i + c]); };
  for (let x = 0; x < aw; x++) { sample(x, 0); sample(x, ah - 1); }
  for (let y = 1; y < ah - 1; y++) { sample(0, y); sample(aw - 1, y); }
  const median = (a: number[]) => { const b = a.slice().sort((p, q) => p - q); return b[b.length >> 1] ?? 255; };
  const paper = ring.map(median);
  // Paper runs round all four sides in one colour; art that reaches the
  // edge (sky at the top, grass at the bottom) doesn't, and is left alone.
  const near = (k: number) => [0, 1, 2].every(c => Math.abs(ring[c][k] - paper[c]) <= TRIM_PAPER_TOLERANCE);
  let same = 0;
  for (let k = 0; k < ring[0].length; k++) if (near(k)) same++;
  const hasPaper = paper.every(v => v >= TRIM_PAPER_MIN)
    && Math.max(...paper) - Math.min(...paper) <= 60
    && same >= ring[0].length * 0.9;
  const white = (x: number, y: number) => {
    const i = (y * aw + x) * 4;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r >= TRIM_NEAR_WHITE && g >= TRIM_NEAR_WHITE && b >= TRIM_NEAR_WHITE) return true;
    return hasPaper && Math.abs(r - paper[0]) <= TRIM_PAPER_TOLERANCE && Math.abs(g - paper[1]) <= TRIM_PAPER_TOLERANCE && Math.abs(b - paper[2]) <= TRIM_PAPER_TOLERANCE;
  };
  const rowIsBorder = (y: number, x0: number, x1: number) => {
    let n = 0;
    for (let x = x0; x < x1; x++) if (white(x, y)) n++;
    return n >= (x1 - x0) * TRIM_LINE_WHITE_SHARE;
  };
  const colIsBorder = (x: number, y0: number, y1: number) => {
    let n = 0;
    for (let y = y0; y < y1; y++) if (white(x, y)) n++;
    return n >= (y1 - y0) * TRIM_LINE_WHITE_SHARE;
  };
  const maxY = Math.floor(ah * TRIM_MAX_PER_SIDE);
  const maxX = Math.floor(aw * TRIM_MAX_PER_SIDE);
  let top = 0, bottom = ah, left = 0, right = aw;
  while (top < maxY && rowIsBorder(top, 0, aw)) top++;
  while (ah - bottom < maxY && rowIsBorder(bottom - 1, 0, aw)) bottom--;
  // Columns are judged only inside the rows that hold content.
  while (left < maxX && colIsBorder(left, top, bottom)) left++;
  while (aw - right < maxX && colIsBorder(right - 1, top, bottom)) right--;
  if (top === 0 && bottom === ah && left === 0 && right === aw) return null;
  const my = Math.round(ah * TRIM_KEEP_MARGIN);
  const mx = Math.round(aw * TRIM_KEEP_MARGIN);
  // Only the thin margin a trim leaves behind: trimming again would just
  // nibble the picture smaller each time.
  const slack = 2;
  if (top <= my + slack && ah - bottom <= my + slack && left <= mx + slack && aw - right <= mx + slack) return null;
  top = Math.max(0, top - my);
  bottom = Math.min(ah, bottom + my);
  left = Math.max(0, left - mx);
  right = Math.min(aw, right + mx);
  const sx = Math.max(0, Math.floor(left / scale));
  const sy = Math.max(0, Math.floor(top / scale));
  const sw = Math.min(srcW, Math.ceil(right / scale)) - sx;
  const sh = Math.min(srcH, Math.ceil(bottom / scale)) - sy;
  if (sw < TRIM_MIN_RESULT_PX || sh < TRIM_MIN_RESULT_PX) return null;
  const remaining = (sw * sh) / (srcW * srcH);
  if (remaining < TRIM_MIN_RESULT_AREA || remaining > 1 - TRIM_MIN_GAIN) return null;
  return { sx, sy, sw, sh };
}

/**
 * Trim near-white borders off an image data URL (the admin editor's
 * "Trim picture borders" button). Returns the trimmed + recompressed
 * data URL, or null when the image has no border worth trimming or
 * isn't an inline PNG/JPEG/WebP.
 */
export async function trimImageDataUrl(dataUrl: string): Promise<string | null> {
  // Pictures stored on the server (Build 40) are fetched first; the
  // trimmed copy goes back as a data: URL and the server stores it.
  if (/^https?:\/\//.test(dataUrl)) {
    try {
      const r = await fetch(dataUrl);
      if (!r.ok) return null;
      const mime = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!/^image\/(png|jpeg|webp)$/.test(mime)) return null;
      const bytes = new Uint8Array(await r.arrayBuffer());
      const out = await compressImage(bytes, mime, 1600, 0.82, { trimBorders: true, onlyIfTrimmed: true });
      return out ? bytesToDataUrl(out.bytes, out.mime) : null;
    } catch {
      return null;
    }
  }
  const m = /^data:(image\/(?:png|jpeg|jpg|webp));base64,/i.exec(dataUrl);
  if (!m) return null;
  try {
    const bin = atob(dataUrl.slice(m[0].length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const mime = m[1].toLowerCase() === "image/jpg" ? "image/jpeg" : m[1].toLowerCase();
    const out = await compressImage(bytes, mime, 1600, 0.82, { trimBorders: true, onlyIfTrimmed: true });
    return out ? bytesToDataUrl(out.bytes, out.mime) : null;
  } catch {
    return null;
  }
}

/**
 * Rick's Sep 30 feedback: compress each EPUB image client-side so
 * fixed-layout books with 28+ pages don't send 20MB+ JSON bodies
 * that nginx rejects with 413. Uses Canvas to decode → resize → re-
 * encode as JPEG. Returns null if the pipeline can't run (browser
 * decode failure, canvas taint, etc.) — caller decides whether to
 * fall back to raw bytes or skip the image.
 */
async function compressImage(
  bytes: Uint8Array,
  sourceMime: string,
  maxDimPx: number,
  quality: number,
  opts: { trimBorders?: boolean; onlyIfTrimmed?: boolean } = {},
): Promise<{ bytes: Uint8Array; mime: string; trimmed: boolean; width: number; height: number } | null> {
  try {
    const sourceView = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([sourceView], { type: sourceMime });
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(blob);
    } catch {
      // Fallback for browsers where createImageBitmap chokes on this
      // format — drop-through via HTMLImageElement.
      const img = await loadImageFromBlob(blob);
      bitmap = img as unknown as ImageBitmap;
    }
    const srcW = bitmap.width, srcH = bitmap.height;
    if (srcW === 0 || srcH === 0) return null;
    // A failed border scan never blocks the import: keep the full image.
    let crop: CropBox | null = null;
    if (opts.trimBorders) {
      try { crop = findTrimBox(bitmap, srcW, srcH); } catch { crop = null; }
    }
    if (opts.onlyIfTrimmed && !crop) return null;
    const box = crop ?? { sx: 0, sy: 0, sw: srcW, sh: srcH };
    let w = box.sw, h = box.sh;
    if (w > maxDimPx || h > maxDimPx) {
      const scale = maxDimPx / Math.max(w, h);
      w = Math.round(w * scale);
      h = Math.round(h * scale);
    }
    const canvas = makeCanvas(w, h);
    const ctx = (canvas as unknown as OffscreenCanvas).getContext("2d") as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!ctx) return null;
    // Prefer WebP where available (smaller, better quality) — fall
    // back to JPEG. Never encode as PNG (lossless is huge).
    const outMime = await pickBestEncodeMime();
    // JPEG has no alpha: paint transparent areas white, not black.
    if (outMime === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.drawImage(bitmap as unknown as CanvasImageSource, box.sx, box.sy, box.sw, box.sh, 0, 0, w, h);
    // Free the decoded picture now: hundreds of them held in memory made a
    // long import crawl (Oct 2026).
    if ("close" in bitmap && typeof bitmap.close === "function") bitmap.close();
    let outBlob: Blob | null;
    if ("convertToBlob" in canvas) {
      outBlob = await (canvas as OffscreenCanvas).convertToBlob({ type: outMime, quality });
    } else {
      outBlob = await new Promise<Blob | null>((resolve) => {
        (canvas as HTMLCanvasElement).toBlob((b) => resolve(b), outMime, quality);
      });
    }
    canvas.width = 0;
    canvas.height = 0;
    if (!outBlob) return null;
    const outBuf = await outBlob.arrayBuffer();
    return { bytes: new Uint8Array(outBuf), mime: outMime, trimmed: !!crop, width: box.sw, height: box.sh };
  } catch {
    return null;
  }
}

async function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return await new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (err) => { URL.revokeObjectURL(url); reject(err); };
    img.src = url;
  });
}

let _bestEncodeMime: "image/webp" | "image/jpeg" | null = null;
async function pickBestEncodeMime(): Promise<"image/webp" | "image/jpeg"> {
  if (_bestEncodeMime) return _bestEncodeMime;
  try {
    const c = typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(1, 1)
      : Object.assign(document.createElement("canvas"), { width: 1, height: 1 });
    let blob: Blob | null = null;
    if ("convertToBlob" in c) {
      blob = await (c as OffscreenCanvas).convertToBlob({ type: "image/webp", quality: 0.8 });
    } else {
      blob = await new Promise((resolve) => {
        (c as HTMLCanvasElement).toBlob((b) => resolve(b), "image/webp", 0.8);
      });
    }
    _bestEncodeMime = blob && blob.type === "image/webp" ? "image/webp" : "image/jpeg";
  } catch {
    _bestEncodeMime = "image/jpeg";
  }
  return _bestEncodeMime;
}

/** Convenience: turn ParsedEpub into the POST /api/admin/books body. */
export function parsedEpubToCreateBody(parsed: ParsedEpub, opts: { condensePublishingPages?: boolean } = {}): Partial<Book> {
  parsed = withPublishingPages(parsed, opts.condensePublishingPages ?? true);
  // The NeverMiss goodbye right after the story, then the publisher's
  // pages (Rick's Build 41 review). The server adds no second goodbye.
  const ending = arrangeEnding(parsed.pages, parsed.bookChapters, { addGoodbye: true });
  if (ending) parsed = { ...parsed, pages: ending.pages, bookChapters: ending.chapters as typeof parsed.bookChapters };
  return {
    id: parsed.suggestedId,
    title: parsed.metadata.title,
    author: parsed.metadata.author,
    tagline: null,
    emoji: "📖",
    spineColor: "#5C3A1E",
    tags: [],
    subjects: parsed.metadata.subjects,
    description: parsed.metadata.description || null,
    chapters: parsed.bookChapters as unknown,
    pages: parsed.pages,
    published: false,
    displayOrder: 100,
  };
}
