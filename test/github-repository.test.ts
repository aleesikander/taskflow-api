import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { createApp } from '../src/app.ts';

const fetchApi = globalThis.fetch;
const route = '/github/repos/octocat/Hello-World';
const githubData = {
  name: 'Hello-World',
  description: null,
  language: null,
  stargazers_count: 10,
  forks_count: 2,
  open_issues_count: 3,
  default_branch: 'master',
  updated_at: '2026-10-01T12:00:00Z',
};

async function startApi(t: TestContext) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return (path = route) => fetchApi(`http://127.0.0.1:${port}${path}`);
}

test('GitHub repository lookup fetches and maps current metadata on every request', async (t) => {
  const api = await startApi(t);
  let stars = 10;
  const upstream = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.github.com/repos/octocat/Hello-World');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('cache-control'), 'no-cache');
    assert.ok(init.signal instanceof AbortSignal);
    return Response.json({ ...githubData, stargazers_count: stars++, extra: true });
  });
  for (const starCount of [10, 11]) {
    const res = await api();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), {
      name: 'Hello-World', description: null, language: null, starCount, forkCount: 2,
      openIssueCount: 3, defaultBranch: 'master', updatedAt: '2026-10-01T12:00:00Z',
    });
  }
  assert.equal(upstream.mock.callCount(), 2);
});

test('invalid GitHub path parameters never reach GitHub', async (t) => {
  const api = await startApi(t);
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(githubData));
  for (const path of ['bad_owner/repo', 'owner/a%2Fb', 'owner/.%2E%0A', 'owner/repo%3F',
    `owner/${'a'.repeat(101)}`, 'owner/repo%0A']) {
    assert.equal((await api('/github/repos/' + path)).status, 400, path);
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('GitHub upstream errors map to public responses', async (t) => {
  const api = await startApi(t);
  const cases = [
    [Response.json({}, { status: 404 }), 404, null],
    [Response.json({}, { status: 403 }), 502, null],
    [Response.json({}, { status: 500 }), 502, null],
    [Response.json({}, { status: 429, headers: { 'Retry-After': '120' } }), 429, '120'],
    [Response.json({}, { status: 403, headers: {
      'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '1',
    } }), 429, '0'],
    [Response.json({ message: 'Secondary rate limit' }, { status: 403 }), 429, '60'],
    [Response.json({ ...githubData, updated_at: 'yesterday' }), 502, null],
    [new Response('invalid JSON'), 502, null],
    [new TypeError('connection failed'), 502, null],
  ] as const;
  for (const [upstream, status, retryAfter] of cases) {
    const stub = t.mock.method(globalThis, 'fetch', async () => {
      if (upstream instanceof Error) throw upstream;
      return upstream;
    });
    const res = await api();
    assert.equal(res.status, status);
    assert.equal(res.headers.get('retry-after'), retryAfter);
    assert.equal(typeof (await res.json()).error, 'string');
    stub.mock.restore();
  }
});

test('GitHub lookup returns 504 when the upstream deadline expires', async (t) => {
  const api = await startApi(t);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (duration: number) => timeout(duration === 5000 ? 10 : duration));
  t.mock.method(globalThis, 'fetch', (_url: string, { signal }: { signal: AbortSignal }) =>
    new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
  assert.equal((await api()).status, 504);
});

test('live GitHub lookup retrieves octocat/Hello-World', {
  skip: process.env.RUN_GITHUB_LIVE !== '1',
}, async (t) => {
  const api = await startApi(t);
  const res = await api();
  const data = await res.json();
  assert.equal(res.status, 200, JSON.stringify(data));
  assert.equal(data.name, 'Hello-World');
  for (const key of ['description', 'language']) {
    assert.ok(data[key] === null || typeof data[key] === 'string', key);
  }
  for (const key of ['starCount', 'forkCount', 'openIssueCount']) {
    assert.ok(Number.isSafeInteger(data[key]) && data[key] >= 0, key);
  }
  assert.equal(typeof data.defaultBranch, 'string');
  assert.ok(data.defaultBranch.length > 0);
  assert.ok(Number.isFinite(Date.parse(data.updatedAt)));
});
