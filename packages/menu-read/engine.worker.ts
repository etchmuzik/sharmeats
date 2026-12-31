/// <reference lib="webworker" />
/**
 * Reads pictures away from the page, so scrolling and typing stay smooth.
 * Everything happens on this device: the photo is not sent to any reading service.
 */
import * as ort from 'onnxruntime-web/wasm';
import { ASSETS } from './assets';
import { NumberReader } from './numbers';
import { readPage } from './page';
import type { Picture, Quad } from './picture';
import { Reader, type Runtime, type Session } from './reader';

export type Ask =
  | { id: number; kind: 'page'; picture: Picture }
  | { id: number; kind: 'lines'; picture: Picture; quads: Quad[] };
export type Answer =
  | { id: number; part: number; stage: 'loading' | 'reading' }
  | { id: number; result: unknown }
  | { id: number; failed: 'download' | 'reading' };

class DownloadError extends Error {}

async function fetchAsset(name: string, onBytes: (bytes: number) => void): Promise<Uint8Array> {
  try {
    const response = await fetch(new URL(`${ASSETS.folder}/${name}`, self.location.origin));
    if (!response.ok || !response.body) throw new Error(String(response.status));
    const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, out) { onBytes(chunk.byteLength); out.enqueue(chunk); } }));
    const bytes = new Uint8Array(await new Response(counted).arrayBuffer());
    // Some servers unpack a .gz on the way.
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  } catch { throw new DownloadError(name); }
}

let engine: Promise<{ reader: Reader; numbers: NumberReader }> | null = null;
function load(onPart: (part: number) => void) {
  engine ??= (async () => {
    let got = 0;
    const count = (bytes: number) => { got += bytes; onPart(Math.min(1, got / ASSETS.bytes)); };
    const [wasm, finder, letters, numbers, dictionary] = await Promise.all([ASSETS.wasm, ASSETS.finder, ASSETS.letters, ASSETS.numbers, ASSETS.dictionary].map(name => fetchAsset(name, count)));
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = wasm;
    const options = { executionProviders: ['wasm'], enableCpuMemArena: false } as const;
    const open = async (model: Uint8Array) => await ort.InferenceSession.create(model, options) as unknown as Session;
    const runtime = ort as unknown as Runtime;
    const words = ['', ...new TextDecoder().decode(dictionary).replace(/\n$/, '').split('\n'), ' '];
    const reader = new Reader(runtime, await open(finder), await open(letters), words);
    return { reader, numbers: new NumberReader(runtime, await open(numbers)) };
  })().catch(error => { engine = null; throw error; });
  return engine;
}

let queue = Promise.resolve();
self.onmessage = (event: MessageEvent<Ask>) => { queue = queue.then(() => answer(event.data)); };

async function answer(ask: Ask): Promise<void> {
  const say = (message: Answer) => self.postMessage(message);
  try {
    const { reader, numbers } = await load(part => say({ id: ask.id, part, stage: 'loading' }));
    if (ask.kind === 'page') {
      say({ id: ask.id, result: await readPage(ask.picture, reader, numbers, part => say({ id: ask.id, part, stage: 'reading' })) });
    } else {
      const texts: string[] = [];
      for (const quad of ask.quads) {
        texts.push((await reader.read(ask.picture, quad)).text);
        say({ id: ask.id, part: texts.length / ask.quads.length, stage: 'reading' });
      }
      say({ id: ask.id, result: texts });
    }
  } catch (error) {
    say({ id: ask.id, failed: error instanceof DownloadError ? 'download' : 'reading' });
  }
}
