// Types for the iPad's copy of the admin's EPUB importer (Build 53, LCP).

/** One two-page spread, as the admin's importer makes it (admin/src/lib/api.ts). */
export interface BookPage {
  leftEmoji?: string;
  leftChapter?: string | null;
  leftBody?: string;
  rightTitle?: string;
  rightTitleSub?: string;
  rightBody?: string;
  rightIsTitle?: boolean;
  imageUrl?: string;
  cue?: string;
  nanaPrompt?: string;
  images?: string[];
  imageCaptions?: string[];
  imageCaption?: string;
  signOff?: boolean;
  isBackMatter?: boolean;
  leftPara?: boolean;
  rightPara?: boolean;
}

/** The book fields the importer fills in (a server book's shape). */
export interface Book {
  id: string;
  title: string;
  author: string;
  tagline: string | null;
  emoji: string;
  spineColor: string;
  tags: string[];
  subjects?: string[];
  description?: string | null;
  chapters: unknown;
  pages: BookPage[];
  published: boolean;
  displayOrder: number;
}

/** One file in the book (JSZip's JSZipObject in the admin). */
export interface ZipEntry {
  name: string;
  dir: boolean;
  async(type: "string"): Promise<string>;
  async(type: "uint8array"): Promise<Uint8Array>;
}

/** The book's files (JSZip in the admin). */
export interface ZipLike {
  forEach(cb: (path: string, entry: ZipEntry) => void): void;
  file(path: string): ZipEntry | null;
}
