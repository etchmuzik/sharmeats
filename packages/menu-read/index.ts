import { ASSETS } from './assets';
import { type ReadDish, type ReadPrice, type ReadSection, type Seen, tooUnclear } from './arrange';
import type { Answer, Ask } from './engine.worker';
import type { Picture, Quad } from './picture';
import type { Pair } from './settle';

export type { ReadDish, ReadPrice, ReadSection };

export type ReadProblem = 'download' | 'reading' | 'unreadable' | 'old-browser';
export class MenuReadError extends Error {
  constructor(readonly problem: ReadProblem) { super(problem); }
}
/** `picture` is a strip of the owner's own menu to show beside what was read. */
export interface FoundDish extends ReadDish { picture: string | null }
export interface FoundSection { name: string; dishes: FoundDish[] }
export interface Progress { stage: 'loading' | 'reading'; part: number; page: number; pages: number }

/** A menu with more pages than this is read up to here, and the owner is told. */
export const MAX_PAGES = 12;
/** Bigger pictures cost memory a small phone does not have and read no better. */
const LONG_EDGE = 2600;
/** What the first reading downloads, for the note beside the button. */
export const DOWNLOAD_MB = Math.max(1, Math.round(ASSETS.bytes / 1_000_000));

/** Everything the reading needs, so an old phone is offered typing instead of an error. */
export function canReadMenus(): boolean {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined' && typeof DecompressionStream !== 'undefined' && typeof createImageBitmap !== 'undefined';
}

type Tell = (stage: 'loading' | 'reading', part: number) => void;
type Asking = { kind: 'page'; picture: Picture } | { kind: 'lines'; picture: Picture; quads: Quad[] };

class Engine {
  private readonly worker = new Worker(/* webpackChunkName: "menu-engine" */ new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
  private readonly waiting = new Map<number, { tell: Tell; done: (value: unknown) => void; fail: (error: MenuReadError) => void }>();
  private next = 0;
  constructor() {
    this.worker.onmessage = (event: MessageEvent<Answer>) => {
      const message = event.data, job = this.waiting.get(message.id);
      if (!job) return;
      if ('stage' in message) { job.tell(message.stage, message.part); return; }
      this.waiting.delete(message.id);
      if ('failed' in message) job.fail(new MenuReadError(message.failed)); else job.done(message.result);
    };
    this.worker.onerror = () => { for (const job of this.waiting.values()) job.fail(new MenuReadError('reading')); this.waiting.clear(); };
  }
  ask(asking: Asking, tell: Tell): Promise<unknown> {
    const id = ++this.next;
    return new Promise((done, fail) => {
      this.waiting.set(id, { tell, done, fail });
      this.worker.postMessage({ id, ...asking } satisfies Ask, [asking.picture.data.buffer as ArrayBuffer]);
    });
  }
  stop() {
    this.worker.terminate();
    for (const job of this.waiting.values()) job.fail(new MenuReadError('reading'));
    this.waiting.clear();
  }
}

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  if (!pen) throw new MenuReadError('unreadable');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  return [canvas, pen];
}

const pixels = (canvas: HTMLCanvasElement, pen: CanvasRenderingContext2D): Picture => ({ data: pen.getImageData(0, 0, canvas.width, canvas.height).data, width: canvas.width, height: canvas.height });

/** A strip of the page with this dish on it. */
function strip(page: HTMLCanvasElement, area: ReadDish['area']): string | null {
  const high = area.bottom - area.top;
  const left = Math.max(0, area.left - high * 0.4), top = Math.max(0, area.top - high * 0.25);
  const width = Math.min(page.width, area.right + high * 0.4) - left, height = Math.min(page.height, area.bottom + high * 0.25) - top;
  if (width < 4 || height < 4) return null;
  const scale = Math.min(1, 640 / width);
  const [canvas, pen] = canvasOf(width * scale, height * scale);
  pen.drawImage(page, left, top, width, height, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}
const withStrips = (page: HTMLCanvasElement, sections: ReadSection[]): FoundSection[] =>
  sections.map(section => ({ name: section.name, dishes: section.dishes.map(dish => ({ ...dish, picture: strip(page, dish.area) })) }));

export interface Reading {
  sections: FoundSection[];
  pagesLeftOut: number;
  /** Pages with writing too fancy or too blurred to make a useful list from. Their dishes are left to a person. */
  pagesUnclear?: number;
}

/**
 * Dishes from one menu file, read on this device. Nothing here is a price list
 * yet: a person has to compare every price before it goes anywhere.
 */
export async function readMenuFile(file: Blob, kind: 'photo' | 'pdf', onProgress: (progress: Progress) => void): Promise<Reading> {
  if (!canReadMenus()) throw new MenuReadError('old-browser');
  const engine = new Engine();
  try {
    if (kind === 'pdf') return await readPdf(file, engine, onProgress);
    let bitmap: ImageBitmap;
    try { bitmap = await createImageBitmap(file); } catch { throw new MenuReadError('unreadable'); }
    const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height));
    const [canvas, pen] = canvasOf(bitmap.width * scale, bitmap.height * scale);
    pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const sections = await engine.ask({ kind: 'page', picture: pixels(canvas, pen) }, (stage, part) => onProgress({ stage, part, page: 1, pages: 1 })) as ReadSection[];
    return tooUnclear(sections) ? { sections: [], pagesLeftOut: 0, pagesUnclear: 1 } : { sections: withStrips(canvas, sections), pagesLeftOut: 0 };
  } finally {
    engine.stop(); // Gives the memory back before the owner starts typing.
  }
}

async function readPdf(file: Blob, engine: Engine, onProgress: (progress: Progress) => void): Promise<Reading> {
  const [pdfjs, { arrangePdfPage, pdfHasText, pdfLines }] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('./pdf')])
    .catch(() => { throw new MenuReadError('download'); });
  pdfjs.GlobalWorkerOptions.workerSrc = `${ASSETS.folder}/${ASSETS.pdfWorker}`;
  const loading = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), enableXfa: false, verbosity: 0 });
  const book = await loading.promise.catch(() => { throw new MenuReadError('unreadable'); });
  try {
    const pages = Math.min(book.numPages, MAX_PAGES);
    const all: FoundSection[] = [];
    const known: Pair[] = [];
    let pagesUnclear = 0;
    for (let number = 1; number <= pages; number++) {
      const tell: Tell = (stage, part) => onProgress({ stage, part, page: number, pages });
      tell('reading', 0);
      const page = await book.getPage(number);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(4, 2200 / Math.max(size.width, size.height)) });
      const [canvas] = canvasOf(viewport.width, viewport.height);
      await page.render({ canvas, viewport }).promise;
      const pen = canvas.getContext('2d', { willReadFrequently: true })!;
      const text = await page.getTextContent();
      const lines: Seen[] = pdfLines(text.items.filter(item => 'str' in item), (x, y) => viewport.convertToViewportPoint(x, y) as [number, number]);
      let sections: ReadSection[] | null = null;
      if (pdfHasText(lines)) {
        sections = await arrangePdfPage(lines, async quads => await engine.ask({ kind: 'lines', picture: pixels(canvas, pen), quads }, tell) as string[], known);
      }
      sections ??= await engine.ask({ kind: 'page', picture: pixels(canvas, pen) }, tell) as ReadSection[];
      if (tooUnclear(sections)) { pagesUnclear++; sections = []; }
      const found = withStrips(canvas, sections);
      // A section that runs over the page goes on under its own name.
      const before = all[all.length - 1];
      if (before && found[0] && !found[0].name) before.dishes.push(...found.shift()!.dishes);
      all.push(...found);
      page.cleanup();
    }
    return { sections: all, pagesLeftOut: book.numPages - pages, pagesUnclear };
  } finally {
    void loading.destroy();
  }
}
