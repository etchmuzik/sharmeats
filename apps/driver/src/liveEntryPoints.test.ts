import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('does not expose a sample shift from any rider entry point', () => {
  const app = new URL('../app/', import.meta.url);
  expect(existsSync(new URL('demo.tsx', app))).toBe(false);
  for (const route of ['signin.tsx', 'home.tsx', '_layout.tsx']) {
    const source = readFileSync(new URL(route, app), 'utf8');
    expect(source).not.toMatch(/DemoShiftLink|demoShift|name="demo"|['"]\/demo['"]/);
  }
});
