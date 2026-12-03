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
| GET | `/countries/:code` | 200 with country information |
| POST | `/qr-code` | 200 with a QR code as a PNG image |
| GET | `/tasks` | 200 with the task list |
| GET | `/tasks/stats` | 200 with task counts and completion percentage |
| GET | `/tasks/export/pdf` | 200 with a downloadable task report |
| POST | `/tasks` | 201 with the created task and its location |
| GET | `/tasks/:id` | 200 with the requested task |
| PATCH | `/tasks/:id` | 200 with the updated task |
| DELETE | `/tasks/:id` | 204 with an empty response |

Send create and update bodies as JSON. A task has a generated UUID, a title of 1–200 characters after trimming, an optional `description` of up to 2,000 characters after trimming, and a Boolean `completed` field that defaults to `false`. Create requests require a title. Update requests require at least one of `title`, `description`, and `completed`. Use an empty string to clear a description. Errors return a JSON object with an `error` message. Invalid input returns 400 and missing tasks return 404.

Zod validates task request bodies and the task list query parameters. Extra fields in create and update bodies return HTTP 400 with `{"error":"Invalid task fields"}`. The task list ignores unrelated query parameters.

```sh
curl -i http://localhost:3000/tasks \
  -H 'Content-Type: application/json' \
  -d '{"title":"Write release notes"}'
```

## Filter and sort tasks

`GET /tasks` accepts the following optional filtering and sorting parameters. Each can appear once.

| Parameter | Values | Default when omitted |
| --- | --- | --- |
| `completed` | `true` for completed tasks or `false` for incomplete tasks | Include both statuses |
| `createdFrom` | Inclusive lower creation-date bound | No lower bound |
| `createdTo` | Inclusive upper creation-date bound | No upper bound |
| `sort` | `asc` for oldest first or `desc` for newest first, by creation time | Keep insertion order |

Creation bounds accept ISO calendar dates (`YYYY-MM-DD`) or timestamps with seconds and an explicit timezone, such as `2024-02-29T12:30:00Z` or `2024-02-29T12:30:00.500-05:00`. Timestamps may include one to three fractional second digits and are compared as absolute times. URL-encode a positive offset's `+` as `%2B`.

A date-only `createdFrom` starts at midnight UTC. A date-only `createdTo` includes the entire UTC day. Use either bound on its own or both together. Empty, repeated, or invalid values and ranges whose lower bound is later than their upper bound return HTTP 400 with a JSON error.

Combine date and completion filters to select tasks before sorting and pagination. Tasks with the same creation time keep their insertion order. Updating a task preserves its creation time.

```sh
curl 'http://localhost:3000/tasks?completed=false&createdFrom=2024-02-01&createdTo=2024-02-29&sort=desc'
```

## Paginate tasks

Use `page` or `limit` to enable pagination on `GET /tasks`. Omit both to receive the existing JSON array.

| Parameter | Values | Default when omitted |
| --- | --- | --- |
| `page` | Base-10 integer from 1 to 9,007,199,254,740,991 | 1 |
| `limit` | Base-10 integer from 1 to 100 | 20 |

Each parameter can appear once. Empty, repeated, or invalid values return HTTP 400 with a JSON error.

```sh
curl 'http://localhost:3000/tasks?completed=false&sort=desc&page=2&limit=20'
```

The API filters and sorts before taking the requested page. The response contains `tasks` and a `pagination` object with `page`, `limit`, `total` (the number of matching tasks), and `totalPages`. A page beyond the last page returns HTTP 200 with an empty `tasks` array and the same totals. When no tasks match, `total` and `totalPages` are both zero.

## Task statistics

`GET /tasks/stats` summarizes all stored tasks. It returns `total`, `completed`, `pending` (incomplete tasks), `completionPercentage` (0 to 100, rounded to two decimal places), and `createdToday`. The `createdToday` count includes tasks created from midnight UTC on the current day up to, but excluding, the next midnight UTC. When there are no tasks, all values are zero.

```json
{"total":3,"completed":1,"pending":2,"completionPercentage":33.33,"createdToday":2}
```

## Export tasks to PDF

`GET /tasks/export/pdf` downloads `tasks.pdf` as `application/pdf`. The report includes the title, description, completion status, and UTC creation date for each task. Missing or empty descriptions appear as a dash. An empty selection produces a valid report with an empty-state message.

The export accepts the same optional `completed`, `createdFrom`, `createdTo`, and `sort` query parameters as the task list. Invalid values return HTTP 400 with the usual JSON error. Rendering failures return HTTP 500 with a JSON error.

```sh
curl --fail 'http://localhost:3000/tasks/export/pdf?completed=false&sort=desc' \
  --output tasks.pdf
```

PDFKit generates the report directly in Node using embedded [Noto Sans v2.015](https://github.com/notofonts/latin-greek-cyrillic/releases/tag/NotoSans-v2.015) for Latin, Greek, and Cyrillic text. Reports repeat column headings on each page, and long descriptions continue across pages. The font is bundled in `assets` under the [SIL Open Font License](assets/NotoSans-OFL.txt). Keep that directory alongside `dist` when deploying the compiled server.

## Generate a QR code

Send a JSON object with a `text` field to `POST /qr-code`. The text must contain a non-whitespace character and fit within 1,024 UTF-8 bytes. The server generates the QR code locally and preserves the submitted text, including leading and trailing whitespace.

```sh
curl --fail http://localhost:3000/qr-code \
  -H 'Content-Type: application/json' \
  -d '{"text":"Taskflow API"}' \
  --output qr-code.png
```

On success the response body is the PNG image with `Content-Type: image/png` and `Cache-Control: no-store`. Invalid input or malformed JSON returns HTTP 400, request bodies larger than 16 KB return HTTP 413, and unexpected generation failures return HTTP 500. Errors use the API's JSON `error` field.

## Look up a country

Set the server's `REST_COUNTRIES_API_KEY` environment variable to a REST Countries v5 API key. Then call `GET /countries/:code` with an ISO 3166-1 alpha-2, alpha-3, or three-digit numeric code. Letter codes are case-insensitive. Preserve leading zeros in numeric codes. [REST Countries API docs](https://restcountries.com/docs/countries)

```sh
curl --fail http://localhost:3000/countries/CA
```

The JSON response contains `name` (the common name), `capital` (an array of capital names), `region`, `population`, and `currencies` (an array of objects with `code`, `name`, and a `symbol` when provided). Missing capital or currency lists are returned as empty arrays.

Errors use the JSON `error` field. Malformed codes return HTTP 400, unknown countries return HTTP 404, and missing server configuration returns HTTP 503. Upstream failures and invalid responses return HTTP 502. The upstream request has a five-second deadline and returns HTTP 504 if it times out.

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs these checks on pushes and pull requests using an Ubuntu runner. `npm test` generates real PDF reports and extracts their text to verify the contents and pagination.

CI also calls the live REST Countries API using the published demo key and the public Canada code `CA`. This checks the provider's live Canada sample. Full country lookups require a regular API key. To run the live test locally with the public demo key, use `REST_COUNTRIES_API_KEY=rc_live_demo RUN_LIVE_REST_COUNTRIES_TEST=1 npm test`. [REST Countries demo documentation](https://restcountries.com/docs#authentication)
