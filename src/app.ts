import { randomUUID } from 'node:crypto';
import { toUSVString } from 'node:util';
import express, { type ErrorRequestHandler } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';

type Task = { id: string; title: string; completed: boolean };
type StoredTask = { task: Task; createdAt: number };

const titleSchema = z.string().trim().min(1).max(200);
const createTaskSchema = z.strictObject({
  title: titleSchema,
  completed: z.boolean().exactOptional(),
});
const updateTaskSchema = createTaskSchema
  .extend({ title: titleSchema.exactOptional() })
  .refine(({ title, completed }) => title !== undefined || completed !== undefined);
const completedQuerySchema = z.enum(['true', 'false']).optional();
const sortQuerySchema = z.enum(['asc', 'desc']).optional();
const maxQrTextBytes = 1024;
const qrCodeSchema = z.strictObject({
  text: z.string().refine((text) =>
    text.trim().length > 0 && Buffer.byteLength(text, 'utf8') <= maxQrTextBytes
      && text === toUSVString(text)),
});

export function createApp() {
  const app = express();
  const tasks = new Map<string, StoredTask>();

  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.post('/qr-code', async (req, res) => {
    const input = qrCodeSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({
        error: `Provide non-blank Unicode text up to ${maxQrTextBytes} UTF-8 bytes`,
      });
    }

    const png = await QRCode.toBuffer(input.data.text);
    return res.type('png').set('Cache-Control', 'no-store').send(png);
  });
  app.get('/tasks', (req, res) => {
    const { completed, sort } = req.query;
    const completedFilter = completedQuerySchema.safeParse(completed);
    if (!completedFilter.success) {
      return res.status(400).json({ error: 'completed must be true or false' });
    }
    const sortOrder = sortQuerySchema.safeParse(sort);
    if (!sortOrder.success) {
      return res.status(400).json({ error: 'sort must be asc or desc' });
    }

    let results = [...tasks.values()];
    if (completedFilter.data !== undefined) {
      results = results.filter(({ task }) => task.completed === (completedFilter.data === 'true'));
    }
    if (sortOrder.data !== undefined) {
      const direction = sortOrder.data === 'asc' ? 1 : -1;
      results.sort((a, b) => direction * (a.createdAt - b.createdAt));
    }
    return res.json(results.map(({ task }) => task));
  });

  app.post('/tasks', (req, res) => {
    const input = createTaskSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid task fields' });

    const { title, completed = false } = input.data;
    const task: Task = { id: randomUUID(), title, completed };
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

    const input = updateTaskSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid task fields' });

    stored.task = { ...stored.task, ...input.data };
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
