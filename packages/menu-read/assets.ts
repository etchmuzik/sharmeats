/**
 * What the reading downloads, made by scripts/menu-read/copy-assets.mjs before a
 * build. A new model means a new folder name: browsers keep these files for good.
 */
export const ASSETS = {
  folder: '/menu-read/v1',
  wasm: 'runtime.wasm.gz',
  finder: 'finder.onnx.gz',
  letters: 'letters.onnx.gz',
  numbers: 'numbers.onnx.gz',
  dictionary: 'dictionary.txt.gz',
  pdfWorker: 'pdf.worker.min.mjs',
  /** All of the above but the last, for the progress bar. The copy script checks it. */
  bytes: 10_050_000,
} as const;
