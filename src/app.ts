import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler } from 'express';

type Task = { id: string; title: string; completed: boolean };
type TaskInput = Partial<Omit<Task, 'id'>>;
type StoredTask = { task: Task; createdAt: number };

function validateTask(body: unknown, creating: boolean): TaskInput | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;

  const fields = body as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (keys.length === 0 || keys.some((key) => key !== 'title' && key !== 'completed')) {
    return null;
  }

  const result: TaskInput = {};
  if (creating || Object.hasOwn(fields, 'title')) {
    if (typeof fields.title !== 'string') return null;
    const title = fields.title.trim();
    if (title.length === 0 || title.length > 200) return null;
    result.title = title;
  }

  if (Object.hasOwn(fields, 'completed')) {
    if (typeof fields.completed !== 'boolean') return null;
    result.completed = fields.completed;
  }
  return result;
}

export function createApp() {
  const app = express();
  const tasks = new Map<string, StoredTask>();

  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/tasks', (req, res) => {
    const { completed, sort } = req.query;
    if (completed !== undefined && completed !== 'true' && completed !== 'false') {
      return res.status(400).json({ error: 'completed must be true or false' });
    }
    if (sort !== undefined && sort !== 'asc' && sort !== 'desc') {
      return res.status(400).json({ error: 'sort must be asc or desc' });
    }

    let results = [...tasks.values()];
    if (completed !== undefined) {
      results = results.filter(({ task }) => task.completed === (completed === 'true'));
    }
    if (sort !== undefined) {
      const direction = sort === 'asc' ? 1 : -1;
      results.sort((a, b) => direction * (a.createdAt - b.createdAt));
    }
    return res.json(results.map(({ task }) => task));
  });

  app.post('/tasks', (req, res) => {
    const input = validateTask(req.body, true);
    if (input?.title === undefined) return res.status(400).json({ error: 'Invalid task fields' });

    const task: Task = { id: randomUUID(), title: input.title, completed: input.completed ?? false };
    tasks.set(task.id, { task, createdAt: Date.now() });
    return res.location(`/tasks/${task.id}`).status(201).json(task);
  });

  app.get('/tasks/:id', (req, res) => {
    const task = tasks.get(req.params.id)?.task;
    if (!task) return res.status(404).json({ error: 'Task not found' });
    return res.json(task);
  });

  app.patch('/tasks/:id', (req, res) => {
    const stored = tasks.get(req.params.id);
    if (!stored) return res.status(404).json({ error: 'Task not found' });

    const input = validateTask(req.body, false);
    if (!input) return res.status(400).json({ error: 'Invalid task fields' });

    stored.task = { ...stored.task, ...input };
    return res.json(stored.task);
  });

  app.delete('/tasks/:id', (req, res) => {
    if (!tasks.delete(req.params.id)) return res.status(404).json({ error: 'Task not found' });
    return res.status(204).end();
  });

  app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));

  const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) return next(error);

    const status = (error as { status?: unknown } | null)?.status;
    switch (status) {
      case 400:
        return res.status(400).json({ error: 'Malformed request' });
      case 413:
        return res.status(413).json({ error: 'Request body too large' });
      case 415:
        return res.status(415).json({ error: 'Unsupported request encoding' });
      default:
        return res.status(500).json({ error: 'Internal server error' });
    }
  };
  app.use(handleError);

  return app;
}
