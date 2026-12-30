import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { databaseProblem, message } from './outside-watch.mjs';

test('reads the database answer', () => {
  assert.equal(databaseProblem(200, { database: true, jobs: true, alerts: true }), null);
  assert.match(databaseProblem(503, { database: true, jobs: false, alerts: true }), /scheduled jobs have stopped/);
  assert.match(databaseProblem(503, { database: true, jobs: true, alerts: false }), /into Telegram/);
  assert.match(databaseProblem(0, null), /isn't answering,/);
  assert.match(databaseProblem(521, null), /isn't answering \(521\)/);
});

test('says each thing once', () => {
  assert.equal(message([], []), '');
  assert.equal(message(['a'], ['a']), '');
  assert.match(message([], ['a']), /^🔴[^]*• a$/);
  assert.match(message(['a'], []), /^✅[^]*• a$/);
});

test('down once, back once, and a dead bot key fails the run', async (t) => {
  const sent = [];
  let up = false, key = 200;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      if (req.url.startsWith('/botT/')) {
        if (req.url.endsWith('/sendMessage')) sent.push(JSON.parse(body).text);
        res.writeHead(key).end('{"ok":true}');
      } else if (req.url.startsWith('/check?from=github')) {
        res.writeHead(up ? 200 : 500).end(up ? '{"database":true,"jobs":true,"alerts":true}' : '{"database":false}');
      } else res.writeHead(200).end('page');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const STATE_FILE = join(mkdtempSync(join(tmpdir(), 'watch-')), 'state.json');
  const run = () => promisify(execFile)(process.execPath, [new URL('./outside-watch.mjs', import.meta.url).pathname], {
    env: { PATH: process.env.PATH, STATE_FILE, WATCH_CHECK: `${base}/check`, WATCH_PAGES: `${base}/`, WATCH_TELEGRAM: base, WATCH_PAUSE_MS: '1',
      TELEGRAM_BOT_TOKEN: 'T', TELEGRAM_OPS_CHAT_ID: '1' } });
  await run(); await run();
  assert.equal(sent.length, 1); assert.match(sent[0], /isn't answering \(500\)/);
  assert.equal(JSON.parse(readFileSync(STATE_FILE, 'utf8')).length, 1);
  up = true; await run(); await run();
  assert.equal(sent.length, 2); assert.match(sent[1], /Back to normal/);
  key = 401;
  await assert.rejects(run(), /getMe answered 401/);
});
