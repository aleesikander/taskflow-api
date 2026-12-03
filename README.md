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
| GET | `/github/repos/:owner/:repo` | 200 with current public GitHub repository information |
| GET | `/countries/:code` | 200 with country information |
| POST | `/documents/markdown/pdf` | 200 with a downloadable Markdown PDF |
| POST | `/images/resize` | 200 with a resized PNG or JPEG |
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

## Resize an image

Send a `multipart/form-data` request with one `image` file and integer `width` and
`height` fields from 1 to 2048 pixels. By default, the image scales to fit within
the requested dimensions, preserving its aspect ratio to the nearest pixel.
Set `preserveAspectRatio=false` to resize to the exact width and height.

```sh
curl --fail-with-body -F image=@photo.jpg -F width=800 -F height=600 \
  http://localhost:3000/images/resize -o resized.jpg
```

The response contains the resized image in its original format with
`Content-Type: image/png` or `image/jpeg`. The endpoint detects the format from
the file contents and uses the FFmpeg binary provided by
`@ffmpeg-installer/ffmpeg` for the server platform.

| Status | Meaning |
| --- | --- |
| 400 | Missing or invalid multipart fields |
| 413 | File exceeds 5 MiB or either input dimension exceeds 4096 pixels |
| 415 | Request is not multipart or the file format is unsupported |
| 422 | Image is unreadable or corrupt |
| 500 | Image processing failed |

## Look up a country

Call `GET /countries/:code` with an ISO 3166-1 alpha-2, alpha-3, or three-digit numeric code. Letter codes are case-insensitive. Preserve leading zeros in numeric codes. Lookups use a bundled snapshot and require no API key or network connection.

```sh
curl --fail http://localhost:3000/countries/CA
```

The JSON response contains `name` (the common name), `capital` (an array of capital names), `region`, `population`, and `currencies` (an array of objects with `code`, `name`, and a `symbol` when provided). Missing capital or currency lists are returned as empty arrays.

Malformed codes return HTTP 400 and codes absent from the dataset return HTTP 404. Both responses use the JSON `error` field.

The snapshot covers 250 countries and territories. It projects the February 25, 2026 REST Countries open-source snapshot onto the fields used by this endpoint. Population and currency data can age between updates. [Pinned source dataset](https://github.com/restcountries/restcountries/blob/ff97f12bb61f8cbc389228d53445f64102cc305f/src/main/resources/countriesV3.1.json) · [Dataset license (MPL 2.0)](assets/countries-LICENSE.txt)

To refresh the snapshot, obtain a newer, redistributable dataset in the same REST Countries v3.1 format and run `node scripts/refresh-countries.mjs path/to/countriesV3.1.json`. Review the generated `src/countries.json` diff, update the source revision and date above, and run the checks before committing.

## Look up a public GitHub repository

```sh
curl --fail-with-body http://localhost:3000/github/repos/octocat/Hello-World
```

Each request fetches current metadata from GitHub's public REST API. No credentials
are required, and the endpoint sends `Cache-Control: no-store` on its responses.
The JSON fields are `name`, `description`, `language`, `starCount`, `forkCount`,
`openIssueCount`, `defaultBranch`, and `updatedAt` (GitHub's ISO 8601 timestamp).
GitHub may return `null` for `description` and `language`. The open issue count
uses GitHub's repository total, which includes open pull requests.

| Status | Meaning |
| --- | --- |
| 400 | Invalid owner or repository name |
| 404 | Repository missing or inaccessible via GitHub's public API |
| 429 | GitHub rate limit reached. Wait for the interval indicated by `Retry-After` |
| 502 | GitHub request failed or returned invalid data |
| 504 | GitHub request exceeded the five-second deadline |

GitHub CI runs a live integration test against `octocat/Hello-World`. To run it
locally with network access, use `RUN_GITHUB_LIVE=1 npm run test:github-live`.

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs these checks on pushes and pull requests using an Ubuntu runner. `npm test` generates real PDF reports and extracts their text to verify the contents and pagination.

Country lookup tests exercise the bundled snapshot through the HTTP endpoint in local runs and GitHub CI.


## Convert Markdown to PDF

Send `POST /documents/markdown/pdf` with `Content-Type: application/json` and
one `markdown` string field. The string must contain non-whitespace text and
fit within 12,288 UTF-8 bytes. The complete JSON request is limited to 16 KiB.

```sh
curl --fail-with-body http://localhost:3000/documents/markdown/pdf \
  -H 'Content-Type: application/json' \
  --data-binary '{"markdown":"# Rover field notes\n\n**Trial complete.**\n\n- Checked the wheels\n- Recorded the results"}' \
  --output document.pdf
```

A successful response downloads `document.pdf` with `Content-Type: application/pdf`
and `Cache-Control: no-store`. The A4 layout supports headings, paragraphs,
bold and italic text, ordered and unordered lists, and fenced code blocks.
Long documents flow across pages automatically. Raw HTML is printed as text.
Links and images display their labels, and the renderer runs without external
resources.

Errors return a JSON `error` message. Invalid input or malformed JSON returns
400, an oversized request returns 413, and an unsupported content type returns
415. A rendering failure returns 500.

The converter uses Marked for Markdown parsing and PDFKit for rendering. Fonts
are bundled with the application, and conversion runs in the Node.js process.
