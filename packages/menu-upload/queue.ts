import { MAX_MENU_FILES, MenuFileError, type MenuProblem, prepareMenuFile } from './prepare';
import { resumableUpload } from './resumable';

export const MENU_BUCKET = 'menu-files';

/** A file the server has recorded. */
export interface MenuFile {
  id: string;
  file_name: string;
  kind: 'photo' | 'pdf';
  storage_path: string;
  created_at: string;
  /** Dishes were made from it, so it stays. */
  used: boolean;
}

/** A file on its way. */
export interface Sending {
  key: string;
  name: string;
  state: 'waiting' | 'sending' | 'checking' | 'offline' | 'failed';
  /** 0 to 1. */
  progress: number;
  problem: MenuProblem | null;
}

export interface MenuUploadState {
  /** null until the first load. */
  files: readonly MenuFile[] | null;
  loadFailed: boolean;
  sending: readonly Sending[];
}

interface Failure { message: string; context?: unknown }
/** The part of the Supabase client used here. Each app passes its own. */
export interface MenuClient {
  auth: {
    getSession(): Promise<{ data: { session: { access_token: string; user: { id: string } } | null } }>;
    onAuthStateChange?(listener: (event: string) => void): unknown;
  };
  rpc(name: string, args: object): PromiseLike<{ data: unknown; error: Failure | null }>;
  functions: { invoke(name: string, options: { body: Record<string, unknown> }): Promise<{ data: unknown; error: unknown }> };
  storage: { from(bucket: string): {
    list(folder: string): Promise<{ data: { name: string }[] | null; error: unknown }>;
  } };
}

export interface MenuUploadOptions {
  client: MenuClient;
  url: string;
  key: string;
  /** The restaurant, or null while the owner is still filling in the application. */
  restaurantId: string | null;
  /** Milliseconds before each try after a dropped connection. Tests shorten it. */
  waits?: readonly number[];
}

const WAITS = [1_000, 3_000, 8_000, 15_000, 30_000] as const;
const FUNCTION_PROBLEM: Record<string, MenuProblem> = {
  unsupported_file: 'type', too_many_files: 'full', already_used: 'used', not_allowed: 'refused', invalid_body: 'refused', not_found: 'refused',
};

/**
 * One restaurant's menu files: what has arrived and what is on its way.
 *
 * It lives outside the page, so sending goes on while the owner moves through
 * the application. One file is sent at a time: on a slow line that finishes
 * something, where ten at once finish nothing. Every step can be repeated, since
 * a file is named after its content and the server records a name once.
 */
export class MenuUploads {
  private state: MenuUploadState = { files: null, loadFailed: false, sending: [] };
  private readonly listeners = new Set<() => void>();
  private readonly jobs = new Map<string, { file: File; stop: AbortController }>();
  private running = false;
  private made = 0;

  constructor(private readonly options: MenuUploadOptions) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly snapshot = () => this.state;

  get busy() { return this.state.sending.some(item => item.state !== 'failed'); }

  private set(patch: Partial<MenuUploadState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private update(key: string, patch: Partial<Sending>) {
    this.set({ sending: this.state.sending.map(item => (item.key === key ? { ...item, ...patch } : item)) });
  }
  private drop(key: string) {
    this.jobs.delete(key);
    this.set({ sending: this.state.sending.filter(item => item.key !== key) });
  }

  /** Reads the list, and finishes a file that arrived just before the page was closed. */
  async load(): Promise<void> {
    try {
      const files = await this.read();
      this.set({ files, loadFailed: false });
      if (!this.busy && await this.finishLeftovers(files)) this.set({ files: await this.read() });
    } catch {
      this.set({ loadFailed: true });
    }
  }
  private async read(): Promise<MenuFile[]> {
    const { data, error } = await this.options.client.rpc('my_menu_files', { p_restaurant_id: this.options.restaurantId });
    if (error || !Array.isArray(data)) throw new Error('list');
    return data as MenuFile[];
  }
  private async finishLeftovers(files: readonly MenuFile[]): Promise<boolean> {
    try {
      const { data: { session } } = await this.options.client.auth.getSession();
      if (!session) return false;
      const folder = `${session.user.id}/${this.options.restaurantId ?? 'new'}`;
      const { data } = await this.options.client.storage.from(MENU_BUCKET).list(folder);
      const known = new Set(files.map(file => file.storage_path));
      const missing = (data ?? []).map(object => `${folder}/${object.name}`).filter(path => !known.has(path));
      for (const path of missing) await this.record(path, path.endsWith('.pdf') ? 'Menu.pdf' : 'Menu photo');
      return missing.length > 0;
    } catch {
      return false; // The list itself is fine; the next visit tries again.
    }
  }

  add(chosen: Iterable<File>) {
    const same = (a: File, b: File) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
    const queued = [...this.jobs.values()].map(job => job.file);
    const fresh: File[] = [];
    for (const file of chosen) if (![...queued, ...fresh].some(other => same(other, file))) fresh.push(file);
    const items = fresh.map((file): Sending => {
      const key = String(++this.made);
      this.jobs.set(key, { file, stop: new AbortController() });
      return { key, name: file.name, state: 'waiting', progress: 0, problem: null };
    });
    this.set({ sending: [...this.state.sending, ...items] });
    void this.work();
  }
  retry(key: string) {
    this.update(key, { state: 'waiting', problem: null });
    void this.work();
  }
  /** Stops a file that is on its way, or clears one that failed. */
  cancel(key: string) {
    this.jobs.get(key)?.stop.abort();
    this.drop(key);
  }

  cancelAll() {
    for (const key of [...this.jobs.keys()]) this.cancel(key);
  }

  async remove(id: string): Promise<MenuProblem | null> {
    try {
      await this.call({ action: 'remove', id });
    } catch (error) {
      return error instanceof MenuFileError ? error.problem : 'connection';
    }
    this.set({ files: (this.state.files ?? []).filter(file => file.id !== id) });
    return null;
  }

  private async work() {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const next = this.state.sending.find(item => item.state === 'waiting');
        const job = next && this.jobs.get(next.key);
        if (!next || !job) return;
        try {
          await this.sendOne(next.key, job.file, job.stop.signal);
          const files = await this.read().catch(() => null);
          this.drop(next.key);
          if (files) this.set({ files, loadFailed: false });
        } catch (error) {
          this.update(next.key, { state: 'failed', problem: error instanceof MenuFileError ? error.problem : 'connection' });
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async sendOne(key: string, file: File, signal: AbortSignal) {
    this.update(key, { state: 'sending', progress: 0 });
    const prepared = await prepareMenuFile(file);
    const { client, url, key: apikey, restaurantId } = this.options;
    const session = async () => {
      const { data } = await client.auth.getSession();
      if (!data.session) throw new MenuFileError('refused');
      return data.session;
    };
    const path = `${(await session()).user.id}/${restaurantId ?? 'new'}/${prepared.stem}.${prepared.ext}`;
    // Sent before, in this visit or an earlier one.
    if (this.state.files?.some(known => known.storage_path.split('/').pop()?.split('.')[0] === prepared.stem)) return;
    if ((this.state.files?.length ?? 0) >= MAX_MENU_FILES) throw new MenuFileError('full');

    const upload = resumableUpload({
      url, key: apikey, bucket: MENU_BUCKET, path, type: prepared.type, blob: prepared.blob, signal,
      token: async () => (await session()).access_token,
      onProgress: progress => this.update(key, { state: 'sending', progress }),
    });
    await this.persist(key, signal, () => upload.run());
    this.update(key, { state: 'checking', progress: 1 });
    await this.persist(key, signal, () => this.record(path, file.name));
  }

  /** Tries again after a dropped connection. Progress in between starts the count over. */
  private async persist(key: string, signal: AbortSignal, step: () => Promise<unknown>) {
    const waits = this.options.waits ?? WAITS;
    const now = () => this.state.sending.find(item => item.key === key);
    let best = 0;
    for (let tries = 0; ;) {
      try { await step(); return; } catch (error) {
        if (error instanceof MenuFileError || signal.aborted) throw error;
        const reached = now()?.progress ?? 0;
        if (reached > best) { best = reached; tries = 0; }
        if (tries >= waits.length) throw error;
        const state = now()?.state ?? 'sending';
        this.update(key, { state: 'offline' });
        await this.pause(waits[tries++], signal);
        if (signal.aborted) throw error;
        this.update(key, { state });
      }
    }
  }
  /** Waits, but goes on at once when the phone says it is back online. */
  private pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise(done => {
      const timer = setTimeout(end, ms);
      function end() {
        clearTimeout(timer);
        window.removeEventListener('online', end);
        signal.removeEventListener('abort', end);
        done();
      }
      window.addEventListener('online', end);
      signal.addEventListener('abort', end);
    });
  }

  private record(path: string, name: string) {
    return this.call({ action: 'add', path, name });
  }
  private async call(body: Record<string, unknown>) {
    const { error } = await this.options.client.functions.invoke('menu-files', { body });
    if (!error) return;
    const context = (error as Failure).context as { json?: () => Promise<unknown> } | undefined;
    let code: string | undefined;
    if (typeof context?.json === 'function') {
      code = ((await context.json().catch(() => null)) as { error?: string } | null)?.error;
    }
    const problem = code && FUNCTION_PROBLEM[code];
    throw problem ? new MenuFileError(problem) : new Error('connection');
  }
}
