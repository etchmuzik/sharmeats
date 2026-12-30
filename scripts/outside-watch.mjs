#!/usr/bin/env node
//
// Looks at Sharm Eats from outside its own database and tells Telegram when it
// is down. Everything else that alerts lives INSIDE that database, so if the
// database stops, nothing else can say so. Run by .github/workflows/outside-watch.yml.
//
// It says "down" once and "back" once. The state between runs is one small file
// that the workflow keeps in the Actions cache.
//
// Env: TELEGRAM_BOT_TOKEN, TELEGRAM_OPS_CHAT_ID, STATE_FILE, and TEST=true to
// send one labelled test message. Never prints the token, the chat or a URL that holds one.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Public, and needs no key: it answers three yes/no questions.
const CHECK = process.env.WATCH_CHECK ?? 'https://ilqpsebcfbaoaogimhud.supabase.co/functions/v1/outside-check';
const PAGES = (process.env.WATCH_PAGES
  ?? 'https://sharmeats.online/ https://merchant.sharmeats.online/ https://admin.sharmeats.online/').split(' ');
const TELEGRAM = process.env.WATCH_TELEGRAM ?? 'https://api.telegram.org';
const PAUSE = Number(process.env.WATCH_PAUSE_MS ?? 20_000);

/** What the database's own answer means. null is "all well". */
export function databaseProblem(status, body) {
  if (body?.database === true) {
    if (body.jobs === false) return "the database's scheduled jobs have stopped, so no order alerts are sent";
    if (body.alerts === false) return 'the database can\'t get its own alerts into Telegram';
    return null;
  }
  return `the database isn't answering${status ? ` (${status})` : ''}, so the apps can't work`;
}

export function message(before, now) {
  const fresh = now.filter((p) => !before.includes(p));
  const over = before.filter((p) => !now.includes(p));
  const lines = [];
  if (fresh.length) lines.push('🔴 Sharm Eats, seen from outside:', ...fresh.map((p) => `• ${p}`));
  if (over.length) lines.push('✅ Back to normal:', ...over.map((p) => `• ${p}`));
  return lines.join('\n');
}

async function get(url, init = {}) {
  try {
    const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    return { status: answer.status, body: await answer.text() };
  } catch {
    return { status: 0, body: '' };
  }
}

const json = (text) => { try { return JSON.parse(text); } catch { return null; } };

async function database() {
  const { status, body } = await get(`${CHECK}?from=github`);
  return databaseProblem(status, json(body));
}

async function page(url) {
  const { status } = await get(url);
  return status >= 200 && status < 300 ? null : `${new URL(url).host} isn't opening${status ? ` (${status})` : ''}`;
}

/** Three looks before it counts: one lost request is not an outage. */
async function look(check) {
  let problem = null;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((done) => setTimeout(done, PAUSE));
    problem = await check();
    if (!problem) return null;
  }
  return problem;
}

async function telegram(method, fields) {
  const { TELEGRAM_BOT_TOKEN: token } = process.env;
  const { status, body } = await get(`${TELEGRAM}/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields),
  });
  if (status !== 200) throw new Error(`Telegram ${method} answered ${status}: ${json(body)?.description ?? 'no answer'}`);
}

async function main() {
  const { TELEGRAM_BOT_TOKEN, TELEGRAM_OPS_CHAT_ID: chat, STATE_FILE, TEST } = process.env;
  if (!TELEGRAM_BOT_TOKEN || !chat) throw new Error('TELEGRAM_BOT_TOKEN or TELEGRAM_OPS_CHAT_ID is missing from the repository secrets');
  // Fails the run, and so sends GitHub's e-mail, when the bot's key is dead.
  await telegram('getMe', {});

  const found = await Promise.all([look(database), ...PAGES.map((url) => look(() => page(url)))]);
  const now = found.filter(Boolean);
  const before = (existsSync(STATE_FILE ?? '') && json(readFileSync(STATE_FILE, 'utf8'))) || [];
  console.log(now.length ? `Problems: ${now.join('; ')}` : 'All well.');

  if (TEST === 'true') {
    await telegram('sendMessage', { chat_id: chat, text: `TEST from Claude: the outside check works. It looked at the database and ${PAGES.length} pages, and ${now.length ? `found: ${now.join('; ')}` : 'all is well'}. Nothing to do.` });
  }
  const text = message(before, now);
  if (!text) return;
  await telegram('sendMessage', { chat_id: chat, text });
  writeFileSync(STATE_FILE, JSON.stringify(now));
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n', { flag: 'a' });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1; });
}
