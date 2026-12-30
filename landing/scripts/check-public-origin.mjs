// Check generated metadata. Do not follow a redirect to another host and accidentally pass.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const live = process.argv.includes('--live');
const site = 'https://sharmeats.com';
async function read(path) {
  if (!live) return readFile(new URL('../out' + path + (path.endsWith('/') ? 'index.html' : ''), import.meta.url), 'utf8');
  const response = await fetch(site + path, {
    redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'Cache-Control': 'no-cache' },
  });
  assert.equal(response.status, 200, path);
  return response.text();
}

if (live && process.env.GITHUB_SHA) {
  assert.equal(JSON.parse(await read('/version.json?cb=' + process.env.GITHUB_SHA)).commit, process.env.GITHUB_SHA);
}
const robots = await read('/robots.txt');
assert.deepEqual(robots.split(/\r?\n/).filter(line => /^sitemap:/i.test(line)), ['Sitemap: ' + site + '/sitemap.xml']);
const sitemap = await read('/sitemap.xml');
assert.doesNotMatch(sitemap, /sharmeats\.online/);
const pages = Array.from(sitemap.matchAll(/<loc>([^<]+)<\/loc>/g), ([, url]) => {
  const page = new URL(url);
  assert.equal(url, site + page.pathname);
  return page.pathname;
});
assert.equal(new Set(pages).size, pages.length);
for (const prefix of ['', 'ar/', 'ru/', 'it/', 'de/']) {
  for (const name of ['', 'delivery-areas/', 'restaurants/', 'hotel-delivery/', 'how-it-works/']) {
    assert.ok(pages.includes('/' + prefix + name), prefix + name);
  }
}
const other = ['/delete-account/', '/delete-account-driver/', '/delete-account-restaurant/'];
for (const prefix of ['', 'ar/', 'ru/', 'it/', 'de/']) other.push('/' + prefix + 'order/', '/' + prefix + 'cook/');
const routes = new Set([...pages, ...other]);
for (const route of routes) {
  const html = (await read(route)).split('</head>')[0];
  const canonical = [...html.matchAll(/<link\b[^>]*\brel="canonical"[^>]*>/gi)];
  assert.equal(canonical.length, 1, route);
  assert.equal(canonical[0][0].match(/\bhref="([^"]+)"/)?.[1], site + route, route);
  assert.doesNotMatch(html, /https?:\/\/(?:www\.)?sharmeats\.online\b/i, route);
}
console.log('Public .com origin OK on ' + pages.length + ' sitemap entries and ' + routes.size + ' canonical pages, including download routes');
