import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startApi } from './start-api.ts';

test('retrieves US public holidays from date.nager.at', { timeout: 10_000 }, async (t) => {
  const request = await startApi(t);
  const response = await request('/holidays?countryCode=US&year=2025');
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.countryCode, 'US');
  assert.equal(body.year, 2025);
  const holidays: { date: string; types: string[] }[] = body.holidays;
  assert.ok(Array.isArray(holidays));
  assert.ok(holidays.some((holiday) =>
    holiday.date === '2025-01-01' && holiday.types.includes('Public')));
});
