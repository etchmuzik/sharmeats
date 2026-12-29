import assert from 'node:assert/strict';
import test from 'node:test';
import { bindStoryMotion } from '../src/components/story/timeline.ts';

for (const mobile of [true, false]) {
  test(`story respects reduced motion and manual choices on ${mobile ? 'mobile' : 'desktop'}`, t => {
    const reduced = Object.assign(new EventTarget(), { matches: true });
    const original = globalThis.matchMedia;
    globalThis.matchMedia = query => query === '(prefers-reduced-motion: reduce)'
      ? reduced : Object.assign(new EventTarget(), { matches: mobile });
    t.after(() => {
      if (original) globalThis.matchMedia = original;
      else delete globalThis.matchMedia;
    });

    const button = new EventTarget();
    const controller = new AbortController();
    const changes = [];
    bindStoryMotion(button, controller.signal, full => changes.push(full));
    assert.deepEqual(changes, [false]);

    function changePreference(matches) {
      reduced.matches = matches;
      reduced.dispatchEvent(new Event('change'));
    }
    changePreference(false);
    assert.equal(changes.at(-1), true);
    changePreference(true);
    assert.equal(changes.at(-1), false);

    button.dispatchEvent(new Event('click'));
    assert.equal(changes.at(-1), true);
    button.dispatchEvent(new Event('click'));
    changePreference(false);
    assert.equal(changes.at(-1), false, 'manual choice lasts for the visit');

    controller.abort();
    const count = changes.length;
    changePreference(true);
    button.dispatchEvent(new Event('click'));
    assert.equal(changes.length, count);
  });
}
