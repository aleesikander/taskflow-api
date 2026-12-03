import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import axios, { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PNG } from 'pngjs';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { createApp } from '../src/app.ts';

const decodeQr: typeof import('jsqr').default = createRequire(import.meta.url)('jsqr');

async function startApi(t: TestContext) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

async function readPdfText(response: Response) {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.match(response.headers.get('content-disposition') ?? '', /^attachment; filename=(?:"tasks\.pdf"|tasks\.pdf)$/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = new Uint8Array(await response.arrayBuffer());
  assert.equal(Buffer.from(data.subarray(0, 5)).toString(), '%PDF-');
  const loading = getDocument({ data });
  try {
    const pdf = await loading.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      pages.push(items.flatMap((item) => 'str' in item ? [item.str] : []).join(' '));
    }
    return pages.join('\f');
  } finally {
    await loading.destroy();
  }
}

test('health check responds and task list starts empty', async (t) => {
  const request = await startApi(t);
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const list = await request('/tasks');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), []);
});

test('converts currency using the matching Frankfurter rate', async (t) => {
  const upstream = t.mock.method(axios, 'get', async (url: string) => {
    assert.equal(url, 'https://api.frankfurter.dev/v2/rate/EUR/USD');
    return { data: { base: 'EUR', quote: 'USD', rate: 1.25, date: '2026-01-15' } };
  });
  const request = await startApi(t);
  for (const amount of [12.5, 0]) {
    const response = await request('/currency/convert', json('POST', { amount, from: ' eur ', to: 'usd' }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      amount, from: 'EUR', to: 'USD', convertedAmount: amount * 1.25, rate: 1.25, date: '2026-01-15',
    });
  }
  assert.equal(upstream.mock.callCount(), 2);
});

test('rejects invalid conversion inputs before calling Frankfurter', async (t) => {
  const upstream = t.mock.method(axios, 'get');
  const request = await startApi(t);
  const valid = { amount: 10, from: 'EUR', to: 'USD' };
  for (const body of [{}, { ...valid, amount: -1 }, { ...valid, amount: '10' },
    { ...valid, amount: null }, { ...valid, from: 'EU' }, { ...valid, to: 'U/D' },
    { ...valid, to: 123 }, { ...valid, rate: 2 }]) {
    const response = await request('/currency/convert', json('POST', body));
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, 'string');
  }
  assert.equal(upstream.mock.callCount(), 0);
});

test('maps Frankfurter errors to JSON responses', async (t) => {
  let upstreamStatus: number | undefined;
  t.mock.method(axios, 'get', async () => {
    const headers = new AxiosHeaders();
    const response = upstreamStatus === undefined ? undefined : {
      status: upstreamStatus, statusText: '', data: {}, headers, config: { headers },
    };
    throw new AxiosError('Upstream failure', undefined, undefined, undefined, response);
  });
  const request = await startApi(t);
  for (const [status, expected, error] of [
    [422, 400, 'Unsupported currency'],
    [404, 422, 'Exchange rate unavailable for this currency pair'],
    [429, 502, 'Exchange rate service unavailable'],
    [500, 502, 'Exchange rate service unavailable'],
    [undefined, 502, 'Exchange rate service unavailable'],
  ] as const) {
    upstreamStatus = status;
    const response = await request('/currency/convert', json('POST', { amount: 10, from: 'EUR', to: 'USD' }));
    assert.equal(response.status, expected);
    assert.deepEqual(await response.json(), { error });
  }
});

test('returns a gateway timeout when the Frankfurter deadline expires', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout', (delay: number) => {
    assert.equal(delay, 5000);
    return AbortSignal.abort();
  });
  t.mock.method(axios, 'get', async (_url: string, options: { signal: AbortSignal }) => {
    assert.equal(options.signal.aborted, true);
    throw new CanceledError();
  });
  const request = await startApi(t);
  const response = await request('/currency/convert', json('POST', { amount: 10, from: 'EUR', to: 'USD' }));
  assert.equal(response.status, 504);
  assert.deepEqual(await response.json(), { error: 'Exchange rate request timed out' });
  assert.equal(timeout.mock.callCount(), 1);
});

test('rejects invalid upstream rates and conversion overflow', async (t) => {
  const valid = { base: 'EUR', quote: 'USD', rate: 2, date: '2026-01-15' };
  let data: unknown;
  t.mock.method(axios, 'get', async () => ({ data }));
  const request = await startApi(t);
  const convert = (amount: number) => request('/currency/convert', json('POST', { amount, from: 'EUR', to: 'USD' }));
  for (const invalid of [null, { ...valid, quote: 'GBP' }, { ...valid, rate: 0 }, { ...valid, date: '2026-02-30' }]) {
    data = invalid;
    const response = await convert(10);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { error: 'Invalid response from exchange rate service' });
  }
  data = valid;
  const response = await convert(Number.MAX_VALUE);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Converted amount is too large' });
});

test('converts currency with the live Frankfurter API', {
  skip: process.env.RUN_LIVE_FRANKFURTER_TEST !== '1',
}, async (t) => {
  const request = await startApi(t);
  const response = await request('/currency/convert', json('POST', { amount: 10, from: 'EUR', to: 'USD' }));
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.amount, 10);
  assert.equal(result.from, 'EUR');
  assert.equal(result.to, 'USD');
  assert.ok(Number.isFinite(result.rate) && result.rate > 0);
  assert.equal(result.convertedAmount, 10 * result.rate);
  assert.match(result.date, /^\d{4}-\d{2}-\d{2}$/);
});

test('generates a PNG QR code that decodes to the submitted text', async (t) => {
  const request = await startApi(t);
  for (const text of ['  Taskflow — café 🌍  ', 'é'.repeat(512)]) {
    const response = await request('/qr-code', json('POST', { text }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('cache-control'), 'no-store');

    const { data, width, height } = PNG.sync.read(Buffer.from(await response.arrayBuffer()));
    const decoded = decodeQr(new Uint8ClampedArray(data), width, height);
    assert.ok(decoded);
    assert.equal(decoded.data, text);
  }
});

test('rejects invalid QR code input with JSON errors', async (t) => {
  const request = await startApi(t);
  for (const body of [{}, { text: '' }, { text: ' \n ' }, { text: 42 }, { text: null },
    { text: 'é'.repeat(513) }, { text: '\ud800' }, { text: 'Valid', extra: true }, []]) {
    const response = await request('/qr-code', json('POST', body));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), {
      error: 'Provide non-blank Unicode text up to 1024 UTF-8 bytes',
    });
  }

  const malformed = await request('/qr-code', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":',
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Malformed request' });
});

test('returns a JSON error when QR code generation fails', async (t) => {
  t.mock.method(QRCode, 'toBuffer', async () => {
    throw new Error('Rendering failed');
  });
  const request = await startApi(t);
  const response = await request('/qr-code', json('POST', { text: 'Taskflow' }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Internal server error' });
});

test('creates, lists, retrieves, updates and deletes a task', async (t) => {
  const request = await startApi(t);
  const created = await request('/tasks', json('POST', { title: '  Write docs  ' }));
  assert.equal(created.status, 201);
  const task = await created.json();
  assert.match(task.id, /^[\da-f-]{36}$/);
  assert.deepEqual(task, { id: task.id, title: 'Write docs', completed: false });
  const path = `/tasks/${task.id}`;
  assert.equal(created.headers.get('location'), path);
  assert.deepEqual(await (await request('/tasks')).json(), [task]);
  const fetched = await request(path);
  assert.equal(fetched.status, 200);
  assert.deepEqual(await fetched.json(), task);
  const updated = await request(path, json('PATCH', { completed: true }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...task, completed: true });
  const deleted = await request(path, { method: 'DELETE' });
  assert.equal(deleted.status, 204);
  assert.equal(await deleted.text(), '');
  assert.equal((await request(path)).status, 404);
  assert.deepEqual(await (await request('/tasks')).json(), []);
});

test('filters by completion and sorts by creation time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000 });
  const request = await startApi(t);
  const oldest = await (await request('/tasks', json('POST', { title: 'Oldest' }))).json();
  t.mock.timers.tick(1_000);
  const completed = await (await request('/tasks', json('POST', {
    title: 'Completed', completed: true,
  }))).json();
  const newest = await (await request('/tasks', json('POST', { title: 'Newest' }))).json();
  t.mock.timers.tick(1_000);
  const updated = await (await request(`/tasks/${oldest.id}`, json('PATCH', {
    title: 'Updated oldest',
  }))).json();

  for (const [query, expected] of [
    ['', [updated, completed, newest]],
    ['?completed=true', [completed]],
    ['?completed=false', [updated, newest]],
    ['?sort=asc', [updated, completed, newest]],
    ['?sort=desc', [completed, newest, updated]],
    ['?completed=false&sort=desc', [newest, updated]],
    ['?extra=1&completed=true', [completed]],
    ['', [updated, completed, newest]],
  ] as const) {
    const response = await request(`/tasks${query}`);
    assert.equal(response.status, 200, query);
    assert.deepEqual(await response.json(), expected, query);
  }
});

test('exports an actual PDF with task details, filters, and creation dates', {
  timeout: 60_000,
}, async (t) => {
  const request = await startApi(t);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-03-01T23:00:00Z') });
  const older = await request('/tasks', json('POST', {
    title: 'Plan & review', description: '  Keep <b>literal</b> text.  ', completed: true,
  }));
  assert.equal(older.status, 201);
  const task = await older.json();
  assert.equal(task.description, 'Keep <b>literal</b> text.');
  t.mock.timers.tick(86_400_000);
  const newer = await request('/tasks', json('POST', { title: 'Publish report' }));
  assert.equal(newer.status, 201);
  const updated = await request(`/tasks/${task.id}`, json('PATCH', {
    description: 'Keep <b>literal</b> text & verify.',
  }));
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).description, 'Keep <b>literal</b> text & verify.');
  t.mock.timers.reset();

  const report = await readPdfText(await request('/tasks/export/pdf?sort=desc'));
  assert.match(report, /Task report/);
  assert.match(report, /Publish report\s+—\s+Incomplete\s+2025-03-02/);
  assert.match(report, /Plan & review\s+Keep <b>literal<\/b> text & verify\.\s+Completed\s+2025-03-01/);
  assert.ok(report.indexOf('Publish report') < report.indexOf('Plan & review'));

  const filtered = await readPdfText(await request('/tasks/export/pdf?completed=true'));
  assert.match(filtered, /Plan & review/);
  assert.doesNotMatch(filtered, /Publish report/);
});

test('exports an empty PDF and rejects invalid export parameters', {
  timeout: 45_000,
}, async (t) => {
  const request = await startApi(t);
  const empty = await readPdfText(await request('/tasks/export/pdf'));
  assert.match(empty, /No tasks to report/);

  for (const [query, error] of [
    ['completed=true&completed=false', 'completed must be true or false'],
    ['sort=newest', 'sort must be asc or desc'],
  ]) {
    const response = await request(`/tasks/export/pdf?${query}`);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
  }
});

test('preserves Unicode and long descriptions across PDF pages', async (t) => {
  const request = await startApi(t);
  const lines = Array.from({ length: 90 }, (_, index) => `Entry ${100 + index} — café`);
  const task = await request('/tasks', json('POST', {
    title: 'Café — Αθήνα — Київ', description: lines.join('\n'),
  }));
  assert.equal(task.status, 201);

  const report = await readPdfText(await request('/tasks/export/pdf'));
  const pages = report.split('\f');
  assert.ok(pages.length > 1);
  assert.match(report, /Café — Αθήνα — Київ/);
  for (const page of pages) assert.match(page, /Title\s+Description\s+Status\s+Created \(UTC\)/);
  assert.deepEqual(report.match(/Entry \d{3} — café/g), lines);
});

test('returns a JSON error when PDF generation fails', async (t) => {
  t.mock.method(PDFDocument.prototype, 'heightOfString', () => {
    throw new Error('Rendering failed');
  });
  const request = await startApi(t);
  assert.equal((await request('/tasks', json('POST', { title: 'Task' }))).status, 201);
  const response = await request('/tasks/export/pdf');
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Internal server error' });
});

test('filters by inclusive UTC creation dates and timestamp bounds', async (t) => {
  const request = await startApi(t);
  let createdAt = 0;
  t.mock.method(Date, 'now', () => createdAt);
  const tasks = [];
  for (const [title, timestamp] of [
    ['Before', '2024-02-28T23:59:59.999Z'],
    ['Start', '2024-02-29T00:00:00.000Z'],
    ['End', '2024-02-29T23:59:59.999Z'],
    ['After', '2024-03-01T00:00:00.000Z'],
  ] as const) {
    createdAt = Date.parse(timestamp);
    const response = await request('/tasks', json('POST', { title }));
    assert.equal(response.status, 201);
    tasks.push(await response.json());
  }

  for (const [query, expected] of [
    ['createdFrom=2024-02-29&createdTo=2024-02-29', tasks.slice(1, 3)],
    ['createdFrom=2024-02-29', tasks.slice(1)],
    ['createdTo=2024-02-29', tasks.slice(0, 3)],
    ['createdFrom=2024-02-29T01:00:00%2B01:00&createdTo=2024-02-29T00:00:00Z', tasks.slice(1, 2)],
    ['createdTo=2024-02-28T22:59:59.999-01:00', tasks.slice(0, 1)],
    ['createdFrom=2024-03-02', []],
  ] as const) {
    const response = await request(`/tasks?${query}`);
    assert.equal(response.status, 200, query);
    assert.deepEqual(await response.json(), expected, query);
  }

  const report = await readPdfText(await request('/tasks/export/pdf?createdFrom=2024-03-01'));
  assert.match(report, /After/);
  assert.doesNotMatch(report, /Before|Start|End/);
});

test('rejects invalid, repeated and reversed creation date bounds', async (t) => {
  const request = await startApi(t);
  for (const parameter of ['createdFrom', 'createdTo']) {
    for (const value of ['', '2024', '2024-02-30', '2023-02-29', '2024-13-01', '2024-02-29%0A',
      '2024-02-29T12:00:00', '2024-02-29T24:00:00Z', '2024-02-29T12:00:00%2B99:00',
      `2024-02-29&${parameter}=2024-02-29`]) {
      const query = `${parameter}=${value}`;
      const response = await request(`/tasks?${query}`);
      assert.equal(response.status, 400, query);
      assert.deepEqual(await response.json(), {
        error: `${parameter} must be a valid ISO date or timestamp with a timezone`,
      }, query);
    }
  }
  const reversed = await request('/tasks?createdFrom=2024-03-01&createdTo=2024-02-29');
  assert.equal(reversed.status, 400);
  assert.deepEqual(await reversed.json(), { error: 'createdFrom must be on or before createdTo' });
});

test('paginates after filtering and sorting and preserves the unpaginated response', async (t) => {
  const request = await startApi(t);
  let createdAt = Date.parse('2024-02-28T23:59:58Z');
  t.mock.method(Date, 'now', () => createdAt);
  const completed = [];
  for (const [title, done] of [
    ['Outside range', true], ['First', true], ['Incomplete', false], ['Second', true], ['Third', true],
  ] as const) {
    createdAt += 1000;
    const response = await request('/tasks', json('POST', { title, completed: done }));
    assert.equal(response.status, 201);
    const task = await response.json();
    if (done && title !== 'Outside range') completed.push(task);
  }

  const selection = '/tasks?completed=true&sort=desc&createdFrom=2024-02-29&createdTo=2024-02-29';
  const sorted = [...completed].reverse();
  assert.deepEqual(await (await request(selection)).json(), sorted);

  for (const [query, page, limit, totalPages, tasks] of [
    ['limit=2', 1, 2, 2, sorted.slice(0, 2)],
    ['page=2&limit=2', 2, 2, 2, sorted.slice(2)],
    ['page=3&limit=2', 3, 2, 2, []],
    ['page=9007199254740991&limit=100', Number.MAX_SAFE_INTEGER, 100, 1, []],
    ['page=1', 1, 20, 1, sorted],
  ] as const) {
    const response = await request(`${selection}&${query}`);
    assert.equal(response.status, 200, query);
    assert.deepEqual(await response.json(), {
      tasks, pagination: { page, limit, total: 3, totalPages },
    }, query);
  }
});

test('returns zero totals for an empty paginated task list', async (t) => {
  const request = await startApi(t);
  const response = await request('/tasks?page=2');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    tasks: [], pagination: { page: 2, limit: 20, total: 0, totalPages: 0 },
  });
});

test('rejects invalid and repeated pagination parameters', async (t) => {
  const request = await startApi(t);
  for (const [parameter, outOfRange, error] of [
    ['page', '9007199254740992', 'page must be a positive safe integer'],
    ['limit', '101', 'limit must be an integer between 1 and 100'],
  ] as const) {
    for (const value of ['', '0', '-1', '1.5', '1e1', '%201', '1%0A', 'abc',
      `1&${parameter}=1`, outOfRange]) {
      const query = `${parameter}=${value}`;
      const response = await request(`/tasks?${query}`);
      assert.equal(response.status, 400, query);
      assert.deepEqual(await response.json(), { error }, query);
    }
  }
});

test('rejects invalid and repeated task list parameters', async (t) => {
  const request = await startApi(t);
  for (const [parameter, invalidValues, error] of [
    ['completed', ['', 'yes', 'False', 'true&completed=false', 'yes&sort=newest'],
      'completed must be true or false'],
    ['sort', ['', 'newest', 'DESC', 'asc&sort=asc'], 'sort must be asc or desc'],
  ] as const) {
    for (const value of invalidValues) {
      const query = `${parameter}=${value}`;
      const response = await request(`/tasks?${query}`);
      assert.equal(response.status, 400, query);
      assert.deepEqual(await response.json(), { error }, query);
    }
  }
  assert.deepEqual(await (await request('/tasks?completed=true&sort=asc')).json(), []);
});

test('rejects invalid create and update requests without changing stored tasks', async (t) => {
  const request = await startApi(t);
  for (const body of [{}, { completed: true }, { title: ' ' }, { title: 'a'.repeat(201) }, { title: 42 },
    { title: 'Valid', completed: 'false' }, { title: 'Valid', id: 'custom' },
    { title: 'Valid', description: 10 }, { title: 'Valid', description: 'a'.repeat(2001) }, []]) {
    const response = await request('/tasks', json('POST', body));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: 'Invalid task fields' });
  }
  assert.deepEqual(await (await request('/tasks')).json(), []);
  const task = await (await request('/tasks', json('POST', { title: 'Original' }))).json();
  const path = `/tasks/${task.id}`;
  for (const body of [{}, { title: null }, { description: null }, { completed: 1 },
    { completed: false, id: 'custom' }, []]) {
    const response = await request(path, json('PATCH', body));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: 'Invalid task fields' });
  }
  assert.deepEqual(await (await request(path)).json(), task);
});

test('trims titles before checking length and accepts explicit false updates', async (t) => {
  const request = await startApi(t);
  const title = 'a'.repeat(200);
  const created = await request('/tasks', json('POST', { title: ` ${title} `, completed: true }));
  assert.equal(created.status, 201);
  const task = await created.json();
  assert.equal(task.title, title);
  assert.equal(task.completed, true);

  const updated = await request(`/tasks/${task.id}`, json('PATCH', { completed: false }));
  assert.equal(updated.status, 200);
  assert.deepEqual(await updated.json(), { ...task, completed: false });
});

test('returns JSON errors for malformed, oversized and missing requests', async (t) => {
  const request = await startApi(t);
  const malformed = await request('/tasks', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":',
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Malformed request' });
  const oversized = await request('/tasks', json('POST', { title: 'a'.repeat(20_000) }));
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: 'Request body too large' });

  for (const init of [undefined, json('PATCH', { completed: true }), json('PATCH', {}),
    { method: 'DELETE' }]) {
    const missing = await request('/tasks/missing', init);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Task not found' });
  }
  const unknown = await request('/unknown');
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: 'Route not found' });
});
