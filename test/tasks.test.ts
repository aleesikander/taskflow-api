import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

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

test('health check responds and task list starts empty', async (t) => {
  const request = await startApi(t);
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const list = await request('/tasks');
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), []);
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

test('rejects creating a second task with the same title', async (t) => {
  const request = await startApi(t);
  const body = { title: 'Write release notes' };
  const first = await request('/tasks', json('POST', body));
  assert.equal(first.status, 201);

  const duplicate = await request('/tasks', json('POST', body));
  assert.equal(duplicate.status, 409);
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
    { title: 'Valid', completed: 'false' }, { title: 'Valid', id: 'custom' }, []]) {
    const response = await request('/tasks', json('POST', body));
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: 'Invalid task fields' });
  }
  assert.deepEqual(await (await request('/tasks')).json(), []);
  const task = await (await request('/tasks', json('POST', { title: 'Original' }))).json();
  const path = `/tasks/${task.id}`;
  for (const body of [{}, { title: null }, { completed: 1 }, { completed: false, id: 'custom' }, []]) {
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
