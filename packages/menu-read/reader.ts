import { findLines } from './detect';
import { type Letters, decode, digitValue, readingOrder, westernDigits } from './letters';
import { type Picture, type Quad, between, cut } from './picture';

/** One line of text as the model saw it. */
export interface Line extends Letters {
  quad: Quad;
  /** The same ink read as a number and nothing else, in Western digits. */
  digits: string;
  digitsSure: number;
}

interface Tensor { data: unknown; dims: readonly number[] }
export interface Session { inputNames: readonly string[]; outputNames: readonly string[]; run(feeds: Record<string, unknown>): Promise<Record<string, Tensor>>; release?(): Promise<void> }
/** The part of ONNX Runtime this uses. */
export interface Runtime { Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => unknown }

const HEIGHT = 48; // What the reading model was trained on.
const LONG_EDGE = 1600;
const MAX_LINES = 400;

export class Reader {
  private readonly digitClasses: number[];
  constructor(private readonly runtime: Runtime, private readonly finder: Session, private readonly letters: Session, private readonly dictionary: readonly string[]) {
    this.digitClasses = dictionary.flatMap((letter, i) => (letter && digitValue(letter) >= 0 ? [i] : []));
  }

  private async run(session: Session, data: Float32Array, dims: number[]): Promise<Tensor> {
    const out = await session.run({ [session.inputNames[0]]: new this.runtime.Tensor('float32', data, dims) });
    return out[session.outputNames[0]];
  }

  /** Every line on the picture. `onLine` hears how far it is. */
  async lines(picture: Picture, onLine?: (done: number, of: number) => void): Promise<Line[]> {
    const scale = Math.min(LONG_EDGE / Math.max(picture.width, picture.height), 2);
    const width = Math.max(32, Math.round((picture.width * scale) / 32) * 32);
    const height = Math.max(32, Math.round((picture.height * scale) / 32) * 32);
    const small = new Float32Array(3 * width * height);
    const whole: Quad = [{ x: 0, y: 0 }, { x: picture.width, y: 0 }, { x: picture.width, y: picture.height }, { x: 0, y: picture.height }];
    cut(picture, whole, width, height, small);
    const map = await this.run(this.finder, small, [1, 3, height, width]);
    const found = findLines(map.data as Float32Array, width, height, picture.width / width, picture.height / height).slice(0, MAX_LINES);
    const lines: Line[] = [];
    for (const quad of found) {
      lines.push(await this.read(picture, quad));
      onLine?.(lines.length, found.length);
    }
    return lines;
  }

  /** What stands inside one tilted rectangle. */
  async read(picture: Picture, quad: Quad): Promise<Line> {
    const ratio = between(quad[0], quad[1]) / Math.max(1, between(quad[0], quad[3]));
    const width = Math.max(16, Math.min(2400, Math.round(HEIGHT * ratio)));
    const stride = Math.max(320, Math.ceil(width / 8) * 8);
    const pixels = new Float32Array(3 * stride * HEIGHT);
    cut(picture, quad, width, HEIGHT, pixels, stride);
    const out = await this.run(this.letters, pixels, [1, 3, HEIGHT, stride]);
    const [, steps, classes] = out.dims;
    const scores = out.data as Float32Array;
    const { raw, sure } = decode(scores, steps, classes, this.dictionary);
    const number = decode(scores, steps, classes, this.dictionary, this.digitClasses);
    return { quad, text: readingOrder(raw).trim(), sure, digits: westernDigits(number.raw), digitsSure: number.sure };
  }
}
