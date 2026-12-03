import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import jpeg from 'jpeg-js';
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

async function readPdfText(response: Response, filename = 'tasks.pdf') {
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  const disposition = response.headers.get('content-disposition');
  assert.ok(disposition === `attachment; filename="${filename}"` ||
    disposition === `attachment; filename=${filename}`);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const data = new Uint8Array(await response.arrayBuffer());
  assert.equal(Buffer.from(data.subarray(0, 5)).toString(), '%PDF-');
  const standardFontDataUrl = fileURLToPath(new URL('./standard_fonts/', import.meta.resolve('pdfjs-dist/package.json')));
  const loading = getDocument({ data, standardFontDataUrl });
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

test('returns the same country for alpha-2, alpha-3, and numeric aliases', async (t) => {
  const request = await startApi(t);
  const response = await request('/countries/ca');
  assert.equal(response.status, 200);
  const canada = await response.json();
  assert.deepEqual(canada, {
    name: 'Canada', capital: ['Ottawa'], region: 'Americas', population: canada.population,
    currencies: [{ code: 'CAD', name: 'Canadian dollar', symbol: '$' }],
  });
  assert.ok(Number.isSafeInteger(canada.population) && canada.population > 0);

  for (const code of ['Can', '124']) {
    const alias = await request(`/countries/${code}`);
    assert.equal(alias.status, 200);
    assert.deepEqual(await alias.json(), canada);
  }

  const leadingZero = await request('/countries/004');
  assert.equal(leadingZero.status, 200);
  assert.equal((await leadingZero.json()).name, 'Afghanistan');
});

test('returns all capitals and preserves empty capital and currency lists', async (t) => {
  const request = await startApi(t);
  const multiple = await request('/countries/ZAF');
  assert.equal(multiple.status, 200);
  const { capital } = await multiple.json();
  assert.deepEqual(new Set(capital), new Set(['Pretoria', 'Bloemfontein', 'Cape Town']));

  const absent = await request('/countries/AQ');
  assert.equal(absent.status, 200);
  const { capital: emptyCapital, currencies } = await absent.json();
  assert.deepEqual({ capital: emptyCapital, currencies }, { capital: [], currencies: [] });
});

test('distinguishes malformed and unknown country codes', async (t) => {
  const request = await startApi(t);
  for (const code of ['A', 'ABCD', 'A1', '12', '1234', 'C%2FA', '%20']) {
    const response = await request(`/countries/${code}`);
    assert.equal(response.status, 400, code);
    assert.deepEqual(await response.json(), {
      error: 'Provide an ISO alpha-2, alpha-3, or three-digit country code',
    });
  }
  for (const code of ['ZZ', 'ZZZ', '000']) {
    const response = await request(`/countries/${code}`);
    assert.equal(response.status, 404, code);
    assert.deepEqual(await response.json(), { error: 'Country not found' });
  }
});

test('returns zero task statistics when there are no tasks', async (t) => {
  const request = await startApi(t);
  const response = await request('/tasks/stats');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    total: 0, completed: 0, pending: 0, completionPercentage: 0, createdToday: 0,
  });
});

test('reports task statistics and reflects updates and deletions', async (t) => {
  t.mock.method(Date, 'now', () => Date.parse('2024-02-29T12:00:00Z'));
  const request = await startApi(t);
  const tasks = [];
  for (const [title, completed] of [['First', true], ['Second', false], ['Third', false]] as const) {
    const response = await request('/tasks', json('POST', { title, completed }));
    assert.equal(response.status, 201);
    tasks.push(await response.json());
  }

  const before = await request('/tasks/stats');
  assert.equal(before.status, 200);
  assert.deepEqual(await before.json(), {
    total: 3, completed: 1, pending: 2, completionPercentage: 33.33, createdToday: 3,
  });

  const updated = await request(`/tasks/${tasks[1].id}`, json('PATCH', { completed: true }));
  assert.equal(updated.status, 200);
  const deleted = await request(`/tasks/${tasks[2].id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 204);

  const after = await request('/tasks/stats');
  assert.equal(after.status, 200);
  assert.deepEqual(await after.json(), {
    total: 2, completed: 2, pending: 0, completionPercentage: 100, createdToday: 2,
  });
});

test('counts tasks created today from UTC midnight up to the next UTC midnight', async (t) => {
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const request = await startApi(t);
  for (const timestamp of [
    '2024-02-28T23:59:59.999Z',
    '2024-02-29T00:00:00.000Z',
    '2024-02-29T23:59:59.999Z',
    '2024-03-01T00:00:00.000Z',
  ]) {
    now = Date.parse(timestamp);
    assert.equal((await request('/tasks', json('POST', { title: timestamp }))).status, 201);
  }

  now = Date.parse('2024-02-29T23:59:59.999Z');
  const beforeMidnight = await request('/tasks/stats');
  assert.equal(beforeMidnight.status, 200);
  assert.deepEqual(await beforeMidnight.json(), {
    total: 4, completed: 0, pending: 4, completionPercentage: 0, createdToday: 2,
  });

  now = Date.parse('2024-03-01T00:00:00.000Z');
  const atMidnight = await request('/tasks/stats');
  assert.equal(atMidnight.status, 200);
  assert.deepEqual(await atMidnight.json(), {
    total: 4, completed: 0, pending: 4, completionPercentage: 0, createdToday: 1,
  });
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

test('renders Markdown sections, emphasis, lists and code into a multipage PDF', async (t) => {
  const request = await startApi(t);
  const sections = Array.from({ length: 32 }, (_, index) =>
    `## Field note ${index + 1}\n\nThe sample rover crossed a quiet gravel path during the morning trial.`);
  const markdown = [
    '# Sample rover report',
    'A **bold observation** and an *italic note*.',
    '- Inspect the wheels\n- Check the sensor',
    '1. Start the trial\n2. Record the result',
    '```js\nconst samples = [4, 8, 12];\n```',
    ...sections,
    '## End of sample report',
  ].join('\n\n');

  const response = await request('/documents/markdown/pdf', json('POST', { markdown }));
  const output = await readPdfText(response, 'document.pdf');
  const pages = output.split('\f');
  assert.ok(pages.length > 1);
  for (const expected of [
    'Sample rover report', 'bold observation', 'italic note', 'Inspect the wheels',
    'Check the sensor', 'Start the trial', 'Record the result',
  ]) {
    assert.ok(pages[0]?.includes(expected), `First page should contain "${expected}"`);
  }
  assert.match(pages[0] ?? '', /1\.\s+Start the trial[\s\S]*2\.\s+Record the result/);
  assert.match((pages[0] ?? '').replace(/\s/g, ''), /constsamples=\[4,8,12\];/);
  assert.doesNotMatch(pages[0] ?? '', /\*\*|`{3}/);
  assert.match(output, /Field note 32[\s\S]*End of sample report/);
  assert.match(pages.at(-1) ?? '', /End of sample report/);
});

test('preserves nested lists, Unicode and a code block that spans pages', async (t) => {
  const request = await startApi(t);
  const code = Array.from({ length: 120 }, (_, index) => `  sample(${index + 1});`).join('\n');
  const markdown = [
    '# Café field notes',
    '0. Sample route\n   - Check **Μήλο** &amp; *thé*',
    `\`\`\`js\n${code}\n\`\`\``,
    'Final reading recorded.',
  ].join('\n\n');
  const response = await request('/documents/markdown/pdf', json('POST', { markdown }));
  const pages = (await readPdfText(response, 'document.pdf')).split('\f');
  assert.ok(pages.length > 1);
  assert.match(pages[0] ?? '', /Café field notes[\s\S]*0\.\s+Sample route[\s\S]*Check Μήλο & thé/);
  assert.match(pages[0] ?? '', /sample\(1\);/);
  assert.match(pages.at(-1) ?? '', /sample\(120\);[\s\S]*Final reading recorded/);
});

test('renders HTML as text and preserves labels without loading linked content', async (t) => {
  const request = await startApi(t);
  const markdown = [
    '# Sample document',
    '<strong>Literal sample HTML</strong>',
    '[Sample reference](https://example.invalid/reference)',
    '![Sample diagram](https://example.invalid/diagram.png)',
  ].join('\n\n');
  const response = await request('/documents/markdown/pdf', json('POST', { markdown }));
  const output = await readPdfText(response, 'document.pdf');
  assert.match(output, /<strong>Literal sample HTML<\/strong>/);
  assert.match(output, /Sample reference/);
  assert.match(output, /Sample diagram/);
});

test('rejects invalid Markdown PDF request bodies', async (t) => {
  const request = await startApi(t);
  const path = '/documents/markdown/pdf';
  for (const body of [
    {}, { markdown: '' }, { markdown: ' \n\t' }, { markdown: 42 },
    { markdown: '# Example', extra: true }, { markdown: 'é'.repeat(6145) },
    { markdown: '\uD800' }, { markdown: 'Sample\0text' },
  ]) {
    const response = await request(path, json('POST', body));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Markdown text/);
  }

  const malformed = await request(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"markdown":',
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Malformed request' });

  const oversized = await request(path, json('POST', { markdown: 'x'.repeat(17 * 1024) }));
  assert.equal(oversized.status, 413);
  assert.deepEqual(await oversized.json(), { error: 'Request body too large' });

  const unsupported = await request(path, { method: 'POST', body: '# Sample text' });
  assert.equal(unsupported.status, 415);
  assert.deepEqual(await unsupported.json(), { error: 'Use Content-Type: application/json' });
});


test('returns a JSON error when the Markdown renderer fails', async (t) => {
  t.mock.method(PDFDocument.prototype, 'heightOfString', () => {
    throw new Error('Rendering failed');
  });
  const request = await startApi(t);
  const response = await request('/documents/markdown/pdf', json('POST', { markdown: '# Sample' }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Could not generate PDF' });
});

function resizeForm(image?: Uint8Array, width = '20', height = '20', preserveAspectRatio?: string) {
  const form = new FormData();
  if (image) form.set('image', new Blob([Uint8Array.from(image)]), 'upload');
  form.set('width', width);
  form.set('height', height);
  if (preserveAspectRatio !== undefined) form.set('preserveAspectRatio', preserveAspectRatio);
  return form;
}

test('resizes a synthetic PNG to fit within the requested dimensions by default', async (t) => {
  const request = await startApi(t);
  const image = new PNG({ width: 80, height: 40 });
  image.data.fill(128);
  const response = await request('/images/resize', {
    method: 'POST', body: resizeForm(PNG.sync.write(image)),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'image/png');
  const resized = PNG.sync.read(Buffer.from(await response.arrayBuffer()));
  assert.equal(resized.width, 20);
  assert.equal(resized.height, 10);
  assert.ok(Math.abs(resized.data.readUInt8(3) - 128) <= 1);
});

test('resizes a synthetic JPEG to the exact requested dimensions when opted out', async (t) => {
  const request = await startApi(t);
  const image = jpeg.encode({ width: 24, height: 48, data: Buffer.alloc(24 * 48 * 4, 128) });
  const response = await request('/images/resize', {
    method: 'POST', body: resizeForm(image.data, '13', '15', 'false'),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  const resized = jpeg.decode(Buffer.from(await response.arrayBuffer()), { tolerantDecoding: false });
  assert.equal(resized.width, 13);
  assert.equal(resized.height, 15);
});

test('validates resize uploads, dimensions and multipart fields', async (t) => {
  const request = await startApi(t);
  const png = PNG.sync.write(new PNG({ width: 4, height: 3 }));
  const duplicate = resizeForm(png);
  duplicate.append('width', '10');

  const cases = [
    { body: resizeForm(), status: 400 },
    { body: resizeForm(png, '0'), status: 400 },
    { body: resizeForm(png, '20', '2049'), status: 400 },
    { body: resizeForm(png, '1.5'), status: 400 },
    { body: resizeForm(png, '10', '10', 'yes'), status: 400 },
    { body: duplicate, status: 400 },
    { body: resizeForm(Buffer.from('GIF89a')), status: 415 },
    { body: resizeForm(png.subarray(0, 33)), status: 422 },
    { body: resizeForm(Buffer.alloc(5 * 1024 * 1024 + 1)), status: 413 },
    { body: resizeForm(PNG.sync.write(new PNG({ width: 4097, height: 1 }))), status: 413 },
  ];

  for (const { body, status } of cases) {
    const response = await request('/images/resize', { method: 'POST', body });
    assert.equal(response.status, status, await response.clone().text());
    assert.equal(typeof (await response.json()).error, 'string');
  }
  const wrongType = await request('/images/resize', json('POST', {}));
  assert.equal(wrongType.status, 415);
  const malformed = await request('/images/resize', {
    method: 'POST', body: 'incomplete', headers: { 'content-type': 'multipart/form-data' },
  });
  assert.equal(malformed.status, 400);
});
