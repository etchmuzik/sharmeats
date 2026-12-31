/** How often an open chat checks for messages the live connection missed. */
export const CHAT_POLL_MS = 20_000;

/**
 * Keeps one open chat in step with the server. Live events are only a hint: they
 * can be missed while the connection starts, drops or sleeps, so the thread is
 * also read again on a slow timer and whenever refresh() is called.
 */
export function chatSync<T extends { id: string }>(io: {
  list: () => Promise<T[]>;
  markRead: () => Promise<void>;
  isMine: (message: T) => boolean;
  isVisible: () => boolean;
  onMessages: (messages: T[]) => void;
  onFirstReadFailed: () => void;
}) {
  let active = true;
  let loaded = false;
  const shown = new Set<string>();

  const receive = (messages: T[]) => {
    if (!active) return;
    io.onMessages(messages);
    if (!io.isVisible()) return; // read when the person comes back, not before
    const unread = messages.filter((m) => !io.isMine(m) && !shown.has(m.id));
    if (!unread.length) return;
    for (const m of unread) shown.add(m.id);
    io.markRead().catch(() => { for (const m of unread) shown.delete(m.id); });
  };

  const refresh = () => {
    if (!active) return; // A reconnect or wake callback may already be queued at blur.
    io.list().then(
      (messages) => { loaded = true; receive(messages); },
      () => { if (active && !loaded) io.onFirstReadFailed(); },
    );
  };

  refresh();
  const timer = setInterval(() => { if (io.isVisible()) refresh(); }, CHAT_POLL_MS);
  return { receive, refresh, stop: () => { active = false; clearInterval(timer); } };
}

/**
 * Opens a live channel once the saved sign-in is attached to the connection.
 * supabase-js sends a join made before that without the sign-in: the server
 * then treats the person as signed out and never delivers a message. That
 * happens when an app or page opens straight into a chat, as from an alert.
 */
export function whenSignedIn(
  realtime: { setAuth: () => Promise<void> },
  open: () => () => void,
): () => void {
  let close: (() => void) | null = null;
  let ended = false;
  const start = () => { if (!ended) close = open(); };
  realtime.setAuth().then(start, start);
  return () => { ended = true; close?.(); };
}

function messageId(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Keeps one id for a message until it is confirmed sent. When the answer to a
 * send is lost, trying the same text again can't store it twice.
 */
export function retryableSend() {
  let pending: { body: string; id: string } | null = null;
  return {
    idFor(body: string): string {
      if (pending?.body !== body) pending = { body, id: messageId() };
      return pending.id;
    },
    sent() { pending = null; },
  };
}
