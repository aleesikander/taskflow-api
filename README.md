# Taskflow API

A small REST API for managing tasks with Express and TypeScript. Tasks are stored in memory and reset when the server restarts.

## Setup

Use Node.js 24 or later and npm.

```sh
npm ci
npm run build
npm start
```

The server listens on port 3000 by default. Set `PORT` to use a different port.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/health` | 200 with `{"status":"ok"}` |
| GET | `/holidays` | 200 with public holidays for a country and year |
| GET | `/tasks` | 200 with the task list |
| POST | `/tasks` | 201 with the created task and its location |
| GET | `/tasks/:id` | 200 with the requested task |
| PATCH | `/tasks/:id` | 200 with the updated task |
| DELETE | `/tasks/:id` | 204 with an empty response |

Send create and update bodies as JSON. A task has a generated UUID, a title of 1–200 characters after trimming, and a Boolean `completed` field that defaults to `false`. Create requests require a title. Update requests require at least one of `title` and `completed`. Errors return a JSON object with an `error` message. Invalid input returns 400 and missing tasks return 404.

Zod validates task request bodies and the `completed` and `sort` query parameters. Extra fields in create and update bodies return HTTP 400 with `{"error":"Invalid task fields"}`. The task list ignores unrelated query parameters.

```sh
curl -i http://localhost:3000/tasks \
  -H 'Content-Type: application/json' \
  -d '{"title":"Write release notes"}'
```

## Filter and sort tasks

`GET /tasks` accepts two optional query parameters. Each can appear once.

| Parameter | Values | Default when omitted |
| --- | --- | --- |
| `completed` | `true` for completed tasks or `false` for incomplete tasks | Include both statuses |
| `sort` | `asc` for oldest first or `desc` for newest first, by creation time | Keep insertion order |

Combine the parameters to filter and sort in the same request. Tasks with the same creation time keep their insertion order. Updating a task preserves its creation time. Empty, repeated, or unsupported values for either parameter return HTTP 400 with a JSON error.

```sh
curl 'http://localhost:3000/tasks?completed=false&sort=desc'
```

## Public holidays

`GET /holidays` requires a two-letter ISO 3166-1 country code (`countryCode`) and a four-digit year (`year`). Country codes are case-insensitive and returned in uppercase.

```sh
curl 'http://localhost:3000/holidays?countryCode=us&year=2025'
```

The response contains `countryCode`, the numeric `year`, and a `holidays` array. Each holiday has an ISO date (`date`), an English `name`, a `localName`, a `global` flag for nationwide holidays, a nullable `counties` array of regional codes, and a `types` array. The endpoint includes entries with a `Public` type, including regional public holidays. Data comes from the [Nager.Date v3 endpoint](https://date.nager.at/api/v3/PublicHolidays/2025/US).

| HTTP status | When it occurs |
| --- | --- |
| 400 | Missing, malformed, or repeated parameters, or a year that the provider does not support |
| 404 | The provider has no data for the country and year |
| 502 | The provider fails or returns an invalid payload |
| 504 | The request to the provider exceeds five seconds |

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs these checks on pushes and pull requests using an Ubuntu runner. The holiday tests in `npm test` mock Axios. CI also runs `npm run test:integration`, which calls the holiday endpoint without mocks and requests the public US holiday calendar for 2025 from `date.nager.at`. The live check requires network access and uses only public country and year values.
