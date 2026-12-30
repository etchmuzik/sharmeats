import { type MenuClient, MenuUploads } from './queue';

export { MAX_MENU_BYTES, MAX_MENU_FILES, type MenuProblem } from './prepare';
export { MENU_BUCKET, type MenuClient, type MenuFile, type MenuUploadState, MenuUploads, type Sending } from './queue';

/** What a phone may offer. HEIC is left out on purpose: iPhones then hand over a JPEG themselves. */
export const MENU_ACCEPT = 'image/*,application/pdf';

const open = new Map<string, MenuUploads>();
let watching = false;

function watch(client: MenuClient) {
  if (watching) return;
  watching = true;
  // The next person on a shared computer starts empty.
  client.auth.onAuthStateChange?.(event => {
    if (event !== 'SIGNED_OUT') return;
    for (const queue of open.values()) queue.cancelAll();
    open.clear();
  });
  // Moving between our own pages is fine; closing the tab stops a file halfway.
  window.addEventListener('beforeunload', event => { if (menuUploadsBusy()) event.preventDefault(); });
}

/** The same queue for the same restaurant, whichever page asks. */
export function menuUploads(client: MenuClient, url: string, key: string, restaurantId: string | null): MenuUploads {
  watch(client);
  const name = restaurantId ?? 'new';
  let queue = open.get(name);
  if (!queue) {
    queue = new MenuUploads({ client, url, key, restaurantId });
    open.set(name, queue);
  }
  return queue;
}

/** True while any file is still on its way. */
export function menuUploadsBusy(): boolean {
  return [...open.values()].some(queue => queue.busy);
}
