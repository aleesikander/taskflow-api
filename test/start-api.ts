import { once } from 'node:events';
import type { TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.ts';

export async function startApi(t: TestContext) {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
}
