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
| GET | `/tasks` | 200 with the task list |
| POST | `/tasks` | 201 with the created task and its location |
| GET | `/tasks/:id` | 200 with the requested task |
| PATCH | `/tasks/:id` | 200 with the updated task |
| DELETE | `/tasks/:id` | 204 with an empty response |

Send create and update bodies as JSON. A task has a generated UUID, a title of 1–200 characters after trimming, and a Boolean `completed` field that defaults to `false`. Create requests require a title. Update requests require at least one of `title` and `completed`. Errors return a JSON object with an `error` message. Invalid input returns 400 and missing tasks return 404.

```sh
curl -i http://localhost:3000/tasks \
  -H 'Content-Type: application/json' \
  -d '{"title":"Write release notes"}'
```

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

GitHub Actions runs these checks on pushes and pull requests using an Ubuntu runner.
