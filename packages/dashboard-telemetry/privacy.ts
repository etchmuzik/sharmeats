// Sentry applies browser integrations before beforeSend. Build a new event so
// newly added SDK fields, URL fragments, user context and breadcrumbs stay local.
type Frame = { filename?: string; lineno?: number; colno?: number };
type Input = {
  event_id?: string;
  timestamp?: number;
  message?: string;
  level?: string;
  tags?: Record<string, unknown>;
  exception?: { values?: { type?: string; stacktrace?: { frames?: Frame[] } }[] };
  debug_meta?: { images?: { code_file?: string; debug_id: string; type: string }[] };
};

const ERROR_TYPES = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError',
  'EvalError', 'AggregateError', 'AbortError', 'NetworkError', 'TimeoutError', 'ChunkLoadError',
]);

function errorType(value = '') {
  return ERROR_TYPES.has(value) || /^PostgrestError (?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(value)
    ? value : 'Error';
}

// The compiled chunk hash identifies the script without sending its URL or any
// route, query or user-controlled path. Use the same name for private debug IDs.
function chunkName(filename: string | undefined, origin: string) {
  if (!filename) return;
  try {
    const url = new URL(filename, origin);
    const hash = /-([a-f0-9]{16})\.js$/.exec(url.pathname)?.[1];
    if (url.origin === origin && url.pathname.startsWith('/_next/static/chunks/') && hash) {
      return 'app:///chunks/' + hash + '.js';
    }
  } catch { /* Source URLs can be absent or syntactically invalid. */ }
}

function position(value?: number) {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function dashboardEvent(input: Input, release: string, origin: string) {
  const base = {
    event_id: /^[a-f\d]{32}$/.test(input.event_id ?? '') ? input.event_id : undefined,
    timestamp: Number.isFinite(input.timestamp) ? input.timestamp : undefined,
    type: undefined, platform: 'javascript', environment: 'production', release,
  };
  if (input.message === 'Dashboard release verification' &&
      input.level === 'info' && input.tags?.release_check === 'deployment' && !input.exception) {
    return { ...base, level: 'info' as const, message: input.message, tags: { release_check: 'deployment' } };
  }
  const values = input.exception?.values?.slice(-5).map(value => {
    const frames = value.stacktrace?.frames?.slice(-40).flatMap(frame => {
      const filename = chunkName(frame.filename, origin);
      return filename ? [{ filename, lineno: position(frame.lineno), colno: position(frame.colno), in_app: true }] : [];
    });
    return { type: errorType(value.type), value: 'Operation failed', ...(frames?.length ? { stacktrace: { frames } } : {}) };
  });
  if (!values?.length) return null;

  const images = input.debug_meta?.images?.flatMap(image => {
    const file = chunkName(image.code_file, origin);
    if (!file || image.type !== 'sourcemap' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(image.debug_id)) return [];
    return [{ type: 'sourcemap' as const, code_file: file, debug_id: image.debug_id }];
  });
  return { ...base, level: 'error' as const, exception: { values }, ...(images?.length ? { debug_meta: { images } } : {}) };
}

type Metric = { type: string; name: string; unit?: string; value: number; attributes?: Record<string, unknown> };

export function queueMetric(metric: Metric, surface: 'dispatch' | 'merchant', release: string) {
  const outcome = metric.attributes?.outcome;
  if (metric.name !== 'dashboard.queue_snapshot.duration' || metric.type !== 'distribution' ||
      metric.unit !== 'millisecond' || !Number.isFinite(metric.value) || metric.value < 0 ||
      (outcome !== 'success' && outcome !== 'failure') || metric.attributes?.surface !== surface) return null;
  return {
    name: metric.name, type: 'distribution' as const, value: metric.value, unit: 'millisecond',
    attributes: { surface, outcome, 'sentry.release': release, 'sentry.environment': 'production' },
  };
}
