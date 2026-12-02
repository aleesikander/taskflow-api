import assert from 'node:assert/strict';
import { test } from 'node:test';
import axios, { AxiosError } from 'axios';
import { startApi } from './start-api.ts';

const usHolidays = '/holidays?countryCode=US&year=2025';
const newYearsDay = {
  date: '2025-01-01',
  name: "New Year's Day",
  localName: "New Year's Day",
  global: true,
  counties: null,
  types: ['Public', 'Bank'],
};

test('normalizes a country code and returns only public holidays', async (t) => {
  const get = t.mock.method(axios, 'get', async () => ({
    data: [
      { ...newYearsDay, countryCode: 'US', fixed: false },
      { ...newYearsDay, date: '2025-02-12', types: ['Observance'] },
    ],
  }));
  const request = await startApi(t);
  const response = await request('/holidays?countryCode=us&year=2025');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { countryCode: 'US', year: 2025, holidays: [newYearsDay] });
  assert.equal(get.mock.callCount(), 1);
  const [url, config] = get.mock.calls[0]!.arguments;
  assert.equal(url, 'https://date.nager.at/api/v3/PublicHolidays/2025/US');
  assert.equal(config?.timeout, 5_000);
  assert.ok(config?.signal);
  assert.equal(config?.maxRedirects, 0);
});

test('rejects missing, malformed and repeated inputs before contacting the provider', async (t) => {
  const get = t.mock.method(axios, 'get', async () => ({ data: [] }));
  const request = await startApi(t);
  for (const query of [
    '', 'year=2025', 'countryCode=US', 'countryCode=USA&year=2025',
    'countryCode=%2F%2F&year=2025', 'countryCode=US&countryCode=CA&year=2025',
    'countryCode=US&year=2025&year=2025', 'countryCode=US&year=2025.5',
    'countryCode=US&year=2e3', 'countryCode=US&year=0000',
  ]) {
    const response = await request(`/holidays?${query}`);
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), {
      error: 'Provide a two-letter countryCode and a four-digit year',
    });
  }
  assert.equal(get.mock.callCount(), 0);
});

test('maps upstream failures to JSON errors', async (t) => {
  const request = await startApi(t);
  for (const [error, status, message] of [
    [new AxiosError('details', 'ECONNABORTED'), 504, 'Holiday provider timed out'],
    [new AxiosError('details', 'ETIMEDOUT'), 504, 'Holiday provider timed out'],
    [new AxiosError('details', 'ECONNRESET'), 502, 'Holiday provider request failed'],
    [Object.assign(new AxiosError(), { response: { status: 400 } }),
      400, 'Year is not supported by the holiday provider'],
    [Object.assign(new AxiosError(), { response: { status: 404 } }),
      404, 'Holiday data not found for this country and year'],
    [Object.assign(new AxiosError(), { response: { status: 503 } }),
      502, 'Holiday provider request failed'],
  ] as const) {
    const get = t.mock.method(axios, 'get', async () => { throw error; });
    try {
      const response = await request(usHolidays);
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { error: message });
    } finally {
      get.mock.restore();
    }
  }
});

test('rejects unexpected upstream data and accepts an empty list', async (t) => {
  let data: unknown = [{ date: '2025-01-01' }];
  t.mock.method(axios, 'get', async () => ({ data }));
  const request = await startApi(t);
  const invalid = await request(usHolidays);
  assert.equal(invalid.status, 502);
  assert.deepEqual(await invalid.json(), { error: 'Invalid response from holiday provider' });

  data = [];
  const empty = await request(usHolidays);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { countryCode: 'US', year: 2025, holidays: [] });
});
