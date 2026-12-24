/** The web app itself: the HTML shell, hashed assets, client-side routes and their cache headers. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from '../helpers';

const dist = mkdtempSync(join(tmpdir(), 'kb-dist-'));
let s: TestServer;

beforeAll(async () => {
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Krikbuzz</title>');
  writeFileSync(join(dist, 'sw.js'), '// service worker');
  writeFileSync(join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  s = await startTestServer({ WEB_DIST: dist });
});
afterAll(async () => {
  await s.close();
  rmSync(dist, { recursive: true, force: true });
});

describe('static web app', () => {
  it.each([
    ['/', 'no-cache', 'text/html'],
    ['/match/demo', 'no-cache', 'text/html'], // client-side route -> index.html
    ['/sw.js', 'no-cache', 'javascript'],
    ['/assets/app-abc123.js', 'public, max-age=31536000, immutable', 'javascript'],
  ])('%s -> 200, cache-control: %s', async (path, cache, type) => {
    const r = await fetch(s.base + path);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe(cache);
    expect(r.headers.get('content-type')).toContain(type);
  });

  it('never serves files outside the web folder, and API 404s stay JSON', async () => {
    for (const path of ['/..%2f..%2fpackage.json', '/assets/..%2f..%2f..%2fetc%2fpasswd']) {
      const body = await (await fetch(s.base + path)).text();
      expect(body).not.toMatch(/"name"|root:/);
    }
    const api = await fetch(`${s.base}/api/nope`);
    expect(api.status).toBe(404);
    expect(await api.json()).toMatchObject({ code: 'NOT_FOUND' });
  });
});
