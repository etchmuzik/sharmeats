/** Only the fixed incident fragment survives login. Never accept a return URL. */
export function reviewFragment(hash: string) {
  return /^#review-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-[1-9][0-9]{0,9}$/i.test(hash)
    ? hash.toLowerCase() : '';
}

export function kitchenPhone(raw: string | null | undefined) {
  const number = raw?.replace(/[ ()-]/g, '');
  return number && /^\+?[0-9]{7,15}$/.test(number) ? number : null;
}
