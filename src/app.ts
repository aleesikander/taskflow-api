import { randomUUID } from 'node:crypto';
import { toUSVString } from 'node:util';
import { compareAsc, isValid, parseISO } from 'date-fns';
import express, { type ErrorRequestHandler } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { generateTasksPdf } from './tasks-pdf.ts';
import { generateMarkdownPdf } from './markdown-pdf.ts';
import { getCountry } from './countries.ts';

type Task = { id: string; title: string; description?: string; completed: boolean };
type StoredTask = { task: Task; createdAt: number };

const titleSchema = z.string().trim().min(1).max(200);
const createTaskSchema = z.strictObject({
  title: titleSchema,
  description: z.string().trim().max(2000).exactOptional(),
  completed: z.boolean().exactOptional(),
});
const updateTaskSchema = createTaskSchema
  .extend({ title: titleSchema.exactOptional() })
  .refine(({ title, description, completed }) =>
    title !== undefined || description !== undefined || completed !== undefined);
const completedQuerySchema = z.enum(['true', 'false']).optional();
const sortQuerySchema = z.enum(['asc', 'desc']).optional();
const creationDatePattern =
  /^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?(?![\s\S])/;
const creationDateQuerySchema = z.string().regex(creationDatePattern).optional();
const positiveIntegerQuerySchema = z.string().min(1).refine((value) => !/\D/.test(value))
  .transform(Number).pipe(z.int().positive());
const pageQuerySchema = positiveIntegerQuerySchema.default(1);
const limitQuerySchema = positiveIntegerQuerySchema.pipe(z.number().max(100)).default(20);
const maxQrTextBytes = 1024;
const qrCodeSchema = z.strictObject({
  text: z.string().refine((text) =>
    text.trim().length > 0 && Buffer.byteLength(text, 'utf8') <= maxQrTextBytes
      && text === toUSVString(text)),
});

const maxMarkdownBytes = 12 * 1024;
const markdownPdfSchema = z.strictObject({
  markdown: z.string().refine((text) =>
    text.trim().length > 0 && Buffer.byteLength(text, 'utf8') <= maxMarkdownBytes
      && text === toUSVString(text) && !text.includes('\0')),
});
let activeMarkdownConversions = 0;

export function createApp() {
  const app = express();
  const tasks = new Map<string, StoredTask>();

  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/countries/:code', getCountry);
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
  app.post('/documents/markdown/pdf', async (req, res) => {
    if (!req.is('application/json')) {
      return res.status(415).json({ error: 'Use Content-Type: application/json' });
    }
    const input = markdownPdfSchema.safeParse(req.body);
    if (!input.success) {
      return res.status(400).json({
        error: `Provide non-blank Markdown text up to ${maxMarkdownBytes} UTF-8 bytes in the markdown field`,
      });
    }
    if (activeMarkdownConversions >= 2) {
      return res.set('Retry-After', '1').status(503).json({ error: 'PDF converter is busy' });
    }

    activeMarkdownConversions++;
    try {
      const pdf = await generateMarkdownPdf(input.data.markdown);
      return res.attachment('document.pdf').set('Cache-Control', 'no-store').send(pdf);
    } catch {
      return res.status(500).json({ error: 'Could not generate PDF' });
    } finally {
      activeMarkdownConversions--;
    }
  });
  app.get('/tasks', (req, res) => {
    const selection = selectTasks(tasks.values(), req.query);
    if (!selection.ok) return res.status(400).json({ error: selection.error });
    const { page, limit } = req.query;
    if (page === undefined && limit === undefined) {
      return res.json(selection.tasks.map(({ task }) => task));
    }

    const parsedPage = pageQuerySchema.safeParse(page);
    if (!parsedPage.success) {
      return res.status(400).json({ error: 'page must be a positive safe integer' });
    }
    const parsedLimit = limitQuerySchema.safeParse(limit);
    if (!parsedLimit.success) {
      return res.status(400).json({ error: 'limit must be an integer between 1 and 100' });
    }

    const pageNumber = parsedPage.data;
    const pageSize = parsedLimit.data;
    const total = selection.tasks.length;
    const totalPages = Math.ceil(total / pageSize);
    const offset = pageNumber <= totalPages ? (pageNumber - 1) * pageSize : total;
    return res.json({
      tasks: selection.tasks.slice(offset, offset + pageSize).map(({ task }) => task),
      pagination: { page: pageNumber, limit: pageSize, total, totalPages },
    });
  });

  app.get('/tasks/stats', (_req, res) => {
    const utcDay = new Date(Date.now());
    const todayStart = utcDay.setUTCHours(0, 0, 0, 0);
    const tomorrowStart = utcDay.setUTCDate(utcDay.getUTCDate() + 1);
    const total = tasks.size;
    let completed = 0;
    let createdToday = 0;
    for (const { task, createdAt } of tasks.values()) {
      if (task.completed) completed++;
      if (createdAt >= todayStart && createdAt < tomorrowStart) createdToday++;
    }
    const completionPercentage = total === 0 ? 0 : Math.round(completed / total * 10_000) / 100;
    return res.json({ total, completed, pending: total - completed, completionPercentage, createdToday });
  });

  app.get('/tasks/export/pdf', async (req, res) => {
    const selection = selectTasks(tasks.values(), req.query);
    if (!selection.ok) return res.status(400).json({ error: selection.error });

    const pdf = await generateTasksPdf(selection.tasks);
    return res.attachment('tasks.pdf').set('Cache-Control', 'no-store').send(pdf);
  });

  app.post('/tasks', (req, res) => {
    const input = createTaskSchema.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'Invalid task fields' });

    const { completed = false, ...fields } = input.data;
    const task = { id: randomUUID(), ...fields, completed };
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

function selectTasks(
  tasks: Iterable<StoredTask>, { completed, sort, createdFrom, createdTo }: Record<string, unknown>,
) {
  const completedFilter = completedQuerySchema.safeParse(completed);
  if (!completedFilter.success) {
    return { ok: false, error: 'completed must be true or false' } as const;
  }
  const sortOrder = sortQuerySchema.safeParse(sort);
  if (!sortOrder.success) {
    return { ok: false, error: 'sort must be asc or desc' } as const;
  }

  const from = parseCreationBound(createdFrom, 'T00:00:00.000Z');
  if (from === null) {
    return { ok: false, error: 'createdFrom must be a valid ISO date or timestamp with a timezone' } as const;
  }
  const to = parseCreationBound(createdTo, 'T23:59:59.999Z');
  if (to === null) {
    return { ok: false, error: 'createdTo must be a valid ISO date or timestamp with a timezone' } as const;
  }
  if (from !== undefined && to !== undefined && compareAsc(from, to) > 0) {
    return { ok: false, error: 'createdFrom must be on or before createdTo' } as const;
  }

  let results = [...tasks];
  if (completedFilter.data !== undefined) {
    results = results.filter(({ task }) => task.completed === (completedFilter.data === 'true'));
  }
  if (from !== undefined || to !== undefined) {
    results = results.filter(({ createdAt }) =>
      (from === undefined || compareAsc(createdAt, from) >= 0)
      && (to === undefined || compareAsc(createdAt, to) <= 0));
  }
  if (sortOrder.data !== undefined) {
    const direction = sortOrder.data === 'asc' ? 1 : -1;
    results.sort((a, b) => direction * (a.createdAt - b.createdAt));
  }
  return { ok: true, tasks: results } as const;
}

function parseCreationBound(value: unknown, utcTime: string) {
  const input = creationDateQuerySchema.safeParse(value);
  if (!input.success) return null;
  if (input.data === undefined) return undefined;
  const date = parseISO(input.data.length === 10 ? input.data + utcTime : input.data);
  return isValid(date) ? date : null;
}
