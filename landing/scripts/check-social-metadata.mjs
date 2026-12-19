// Check the tags social crawlers see in the static response, not React props.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const site = 'https://sharmeats.online';
const fallbackTitle = 'Sharm Eats — food delivery in Sharm El Sheikh';
const fallbackDescription = 'Explore local food in Sharm El Sheikh. Check delivery availability at your address in the Sharm Eats app.';
const pages = [
  ['/track/', 'Follow a delivery — Sharm Eats', /delivery someone shared with you/, '/track/'],
  ['/privacy/', 'Privacy Policy — Sharm Eats', /collects, uses, and protects your information/, '/privacy/'],
  ['/partner-terms/', 'Partner Terms — Sharm Eats', /restaurant accepts when applying to sell/, '/partner-terms/'],
  ['/terms/', fallbackTitle, new RegExp(fallbackDescription.replaceAll('.', '\\.')), undefined],
  ['/hotel-delivery/', 'Food delivery to hotels in Sharm El Sheikh | Sharm Eats', /ask reception where outside couriers can hand over food/, '/hotel-delivery/'],
];

for (const [route, title, description, previewPath] of pages) {
  const html = await readFile(new URL('../out' + route + 'index.html', import.meta.url), 'utf8');
  const head = html.split('</head>', 1)[0];
  const byAttribute = (tagName, attribute, key, output) => {
    const tags = Array.from(head.matchAll(new RegExp(`<${tagName}\\b[^>]*>`, 'g')), match => match[0]);
    const matches = tags.filter(tag => tag.includes(`${attribute}="${key}"`));
    assert.ok(matches.length <= 1, `${route} duplicate ${key}`);
    return matches[0]?.match(new RegExp(`\\b${output}="([^"]*)"`))?.[1];
  };
  const meta = (attribute, key) => byAttribute('meta', attribute, key, 'content');
  assert.equal(meta('property', 'og:title'), title, route);
  assert.equal(meta('name', 'twitter:title'), title, route);
  const og = meta('property', 'og:description');
  const twitter = meta('name', 'twitter:description');
  assert.match(og ?? '', description, route);
  assert.equal(twitter, og, route);
  assert.doesNotMatch(og, /hotel[- ]room delivery|credits when we miss|ETA[- ]credits/i, route);
  assert.equal(meta('property', 'og:url'), previewPath ? site + previewPath : undefined, route);
  assert.equal(meta('name', 'twitter:card'), 'summary_large_image', route);
  assert.ok(meta('property', 'og:image'), `${route} needs an Open Graph image`);
  assert.ok(meta('name', 'twitter:image'), `${route} needs a Twitter image`);

  if (route === '/track/') {
    assert.equal(meta('name', 'robots'), 'noindex, nofollow', route);
    assert.equal(meta('name', 'referrer'), 'no-referrer', route);
  }
  if (route === '/privacy/' || route === '/partner-terms/' || route === '/terms/' || route === '/hotel-delivery/') {
    assert.equal(byAttribute('link', 'rel', 'canonical', 'href'), site + route, route);
  }
  if (route === '/hotel-delivery/') assert.equal(meta('name', 'robots'), 'index, follow', route);
  console.log(`✓ ${route} social preview and metadata`);
}
