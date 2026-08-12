import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const LATENCY = Number(process.env.LATENCY_MS ?? 220);   // simulated network
const FLAKY = Number(process.env.FLAKY_RATE ?? 0.12);    // % of writes that fail

const app = express();
app.use(express.json());

/* ------------------------------ mock database ------------------------------ */
const PEOPLE = ['Ada', 'Grace', 'Linus', 'Margaret', 'Ken'];
const STATUSES = ['backlog', 'in_progress', 'review', 'done'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rid = () => Math.random().toString(36).slice(2, 9);
const pick = (a) => a[Math.floor(Math.random() * a.length)];

let tasks = [
  ['Rip out legacy auth cookie', 'backlog', 'high', 'Ada', 5],
  ['Skeleton states for slow networks', 'backlog', 'medium', 'Grace', 2],
  ['Audit bundle size (< 60kb gz)', 'backlog', 'low', 'Ken', 3],
  ['Keyboard-only board navigation', 'in_progress', 'high', 'Margaret', 5],
  ['Optimistic updates + rollback', 'in_progress', 'high', 'Ada', 8],
  ['Command palette (⌘K)', 'in_progress', 'medium', 'Linus', 3],
  ['Reduce CLS on first paint', 'review', 'medium', 'Grace', 2],
  ['SSE reconnect backoff', 'review', 'low', 'Ken', 1],
  ['Dark mode tokens', 'done', 'low', 'Linus', 2],
  ['Focus-visible rings everywhere', 'done', 'medium', 'Margaret', 1],
  ['Ship /api/board contract', 'done', 'high', 'Ada', 3],
].map(([title, status, priority, assignee, points], i) => ({
  id: rid(), title, status, priority, assignee, points,
  order: (i + 1) * 100, updatedAt: Date.now(),
}));

const velocity = [3, 5, 2, 6, 4, 7, 5]; // tasks shipped per day, last 7 days

/* --------------------------- live updates over SSE -------------------------- */
let clients = [];
const broadcast = (event, data) => {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  clients.forEach((res) => res.write(frame));
};

app.get('/api/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  clients.push(res);
  broadcast('presence', { viewers: clients.length });
  req.on('close', () => {
    clients = clients.filter((c) => c !== res);
    broadcast('presence', { viewers: clients.length });
  });
});

setInterval(() => clients.forEach((c) => c.write(': ping\n\n')), 25_000);

// a "teammate" nudges the board every so often so the UI stays alive
setInterval(() => {
  if (!clients.length) return;
  const pool = tasks.filter((t) => t.status !== 'done');
  if (!pool.length) return;
  const task = pick(pool);
  task.status = STATUSES[STATUSES.indexOf(task.status) + 1];
  task.order = Math.max(...tasks.map((t) => t.order)) + 100;
  task.updatedAt = Date.now();
  broadcast('task', { task, actor: pick(PEOPLE), action: 'moved' });
}, 14_000);

/* ---------------------------------- API ----------------------------------- */
app.get('/api/board', async (_req, res) => {
  await wait(LATENCY + Math.random() * 250);
  res.json({ tasks, velocity, people: PEOPLE });
});

app.post('/api/tasks', async (req, res) => {
  await wait(LATENCY);
  const { id, title, status = 'backlog', priority = 'medium', assignee = 'Ada', points = 2, order } = req.body || {};
  if (!title?.trim()) return res.status(400).json({ error: 'title is required' });
  const task = {
    id: id || rid(), title: title.trim(), status, priority, assignee, points,
    order: order ?? Math.min(...tasks.map((t) => t.order), 100) - 100,
    updatedAt: Date.now(),
  };
  tasks = [...tasks.filter((t) => t.id !== task.id), task];
  broadcast('task', { task, actor: req.get('x-actor') || 'someone', action: 'created' });
  res.status(201).json(task);
});

app.patch('/api/tasks/:id', async (req, res) => {
  await wait(LATENCY);
  if (Math.random() < FLAKY) return res.status(503).json({ error: 'upstream timeout' });
  const task = tasks.find((t) => t.id === req.params.id);
  if (!task) return res.status(404).json({ error: 'not found' });
  const { title, status, priority, order, assignee, points } = req.body || {};
  Object.assign(task, {
    ...(title !== undefined && { title }),
    ...(status !== undefined && { status }),
    ...(priority !== undefined && { priority }),
    ...(order !== undefined && { order }),
    ...(assignee !== undefined && { assignee }),
    ...(points !== undefined && { points }),
    updatedAt: Date.now(),
  });
  broadcast('task', { task, actor: req.get('x-actor') || 'someone', action: 'moved' });
  res.json(task);
});

app.delete('/api/tasks/:id', async (req, res) => {
  await wait(LATENCY);
  if (Math.random() < FLAKY) return res.status(503).json({ error: 'upstream timeout' });
  tasks = tasks.filter((t) => t.id !== req.params.id);
  broadcast('delete', { id: req.params.id, actor: req.get('x-actor') || 'someone' });
  res.status(204).end();
});

/* ------------------------------ static hosting ----------------------------- */
const dist = path.join(__dirname, 'dist');
app.use(express.static(dist, { index: false, maxAge: '1h' }));
app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));

app.listen(PORT, () => console.log(`FlowBoard on http://localhost:${PORT}`));