import { Fragment, memo, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

/* =============================== constants =============================== */
const COLUMNS = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'in_progress', label: 'In progress', wip: 3 },
  { id: 'review', label: 'In review', wip: 2 },
  { id: 'done', label: 'Done' },
];
const PRIORITIES = ['low', 'medium', 'high'];
const labelOf = (id) => COLUMNS.find((c) => c.id === id)?.label ?? id;
const cx = (...c) => c.filter(Boolean).join(' ');
const hueOf = (s) => [...s].reduce((a, c) => a + c.charCodeAt(0) * 13, 0) % 360;

// per-tab identity, so a second browser tab looks like a real teammate
const ME = (() => {
  let id = sessionStorage.getItem('flow:me');
  if (!id) sessionStorage.setItem('flow:me', (id = `you-${Math.random().toString(36).slice(2, 6)}`));
  return id;
})();

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-actor': ME },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `${res.status} ${res.statusText}`);
  return res.status === 204 ? null : res.json();
}

/* ================================= hooks ================================= */
function useStickyState(key, initial) {
  const [value, setValue] = useState(() => {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : initial; } catch { return initial; }
  });
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }, [key, value]);
  return [value, setValue];
}

function useDebounced(value, ms = 180) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => { const t = setTimeout(() => setDebounced(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return debounced;
}

function useToasts() {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((toast) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-2), { id, ...toast }]);
    setTimeout(() => dismiss(id), toast.timeout ?? 6000);
  }, [dismiss]);
  return { toasts, push, dismiss };
}

/** EventSource wrapper: latest-callback ref so re-renders never re-open the stream. */
function useEventStream(onEvent) {
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    const es = new EventSource('/api/events');
    const subs = ['task', 'delete', 'presence'].map((type) => {
      const handler = (e) => cb.current(type, JSON.parse(e.data));
      es.addEventListener(type, handler);
      return [type, handler];
    });
    return () => { subs.forEach(([t, h]) => es.removeEventListener(t, h)); es.close(); };
  }, []);
}

/* ================================ reducer ================================ */
const initialState = { status: 'loading', error: null, tasks: [], velocity: [], people: [] };

function reducer(state, action) {
  switch (action.type) {
    case 'loading': return { ...state, status: 'loading', error: null };
    case 'ready': return { ...state, status: 'ready', error: null, tasks: action.tasks, velocity: action.velocity, people: action.people };
    case 'error': return { ...state, status: 'error', error: action.error };
    case 'upsert': {
      const exists = state.tasks.some((t) => t.id === action.task.id);
      return {
        ...state,
        tasks: exists
          ? state.tasks.map((t) => (t.id === action.task.id ? { ...t, ...action.task } : t))
          : [...state.tasks, action.task],
      };
    }
    case 'remove': return { ...state, tasks: state.tasks.filter((t) => t.id !== action.id) };
    default: return state;
  }
}

/* ================================== app ================================== */
export default function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const tasksRef = useRef(state.tasks);
  tasksRef.current = state.tasks;

  const { toasts, push, dismiss } = useToasts();
  const [theme, setTheme] = useStickyState('flow:theme', 'dark');
  const [filters, setFilters] = useStickyState('flow:filters', { priority: 'all', assignee: 'all' });
  const [query, setQuery] = useState('');
  const q = useDebounced(query).trim().toLowerCase();

  const [dragId, setDragId] = useState(null);
  const [dropAt, setDropAt] = useState(null);      // { col, index }
  const [focusId, setFocusId] = useState(null);
  const [editingId, setEditingId] = useState(null);
  const [composing, setComposing] = useState(null); // column id
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [presence, setPresence] = useState(1);
  const [feed, setFeed] = useState([]);
  const [live, setLive] = useState('');             // screen-reader announcements
  const searchRef = useRef(null);

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  /* ------------------------------- data load ------------------------------ */
  const load = useCallback(async () => {
    dispatch({ type: 'loading' });
    try { dispatch({ type: 'ready', ...(await api('/board')) }); }
    catch (e) { dispatch({ type: 'error', error: e.message }); }
  }, []);
  useEffect(() => { load(); }, [load]);

  useEventStream((type, data) => {
    if (type === 'presence') return setPresence(data.viewers);
    if (type === 'delete') { if (data.actor !== ME) dispatch({ type: 'remove', id: data.id }); return; }
    dispatch({ type: 'upsert', task: data.task });
    if (data.actor !== ME) {
      setFeed((f) => [{ key: `${data.task.id}:${data.task.updatedAt}`, text: `${data.actor} ${data.action} “${data.task.title}”` }, ...f].slice(0, 3));
      setLive(`${data.actor} ${data.action} ${data.task.title}`);
    }
  });

  /* ------------------------- optimistic mutations ------------------------- */
  const patch = useCallback(async (id, changes) => {
    const before = tasksRef.current.find((t) => t.id === id);
    if (!before) return;
    dispatch({ type: 'upsert', task: { ...before, ...changes } });          // optimistic
    try {
      dispatch({ type: 'upsert', task: await api(`/tasks/${id}`, { method: 'PATCH', body: changes }) });
    } catch (e) {
      dispatch({ type: 'upsert', task: before });                            // rollback
      push({ tone: 'error', message: `Couldn’t save “${before.title}” — reverted (${e.message})` });
    }
  }, [push]);

  const create = useCallback(async (draft) => {
    const temp = { id: `tmp-${Math.random().toString(36).slice(2)}`, priority: 'medium', assignee: 'Ada', points: 2, order: Date.now(), pending: true, ...draft };
    dispatch({ type: 'upsert', task: temp });
    try {
      const saved = await api('/tasks', { method: 'POST', body: { ...temp, id: undefined, pending: undefined, order: undefined } });
      dispatch({ type: 'remove', id: temp.id });
      dispatch({ type: 'upsert', task: saved });
      setFocusId(saved.id);
      setLive(`Created ${saved.title}`);
    } catch (e) {
      dispatch({ type: 'remove', id: temp.id });
      push({ tone: 'error', message: `Couldn’t create task (${e.message})` });
    }
  }, [push]);

  const remove = useCallback(async (task) => {
    dispatch({ type: 'remove', id: task.id });
    try {
      await api(`/tasks/${task.id}`, { method: 'DELETE' });
      push({
        message: `Deleted “${task.title}”`,
        actionLabel: 'Undo',
        onAction: async () => {
          try { dispatch({ type: 'upsert', task: await api('/tasks', { method: 'POST', body: task }) }); }
          catch { push({ tone: 'error', message: 'Undo failed' }); }
        },
      });
    } catch (e) {
      dispatch({ type: 'upsert', task });
      push({ tone: 'error', message: `Couldn’t delete — restored (${e.message})` });
    }
  }, [push]);

  /* --------------------------- derived view data -------------------------- */
  const visible = useMemo(() => state.tasks.filter((t) =>
    (filters.priority === 'all' || t.priority === filters.priority) &&
    (filters.assignee === 'all' || t.assignee === filters.assignee) &&
    (!q || t.title.toLowerCase().includes(q) || t.assignee.toLowerCase().includes(q))
  ), [state.tasks, filters, q]);

  const columns = useMemo(() => COLUMNS.map((c) => ({
    ...c, items: visible.filter((t) => t.status === c.id).sort((a, b) => a.order - b.order),
  })), [visible]);
  const columnsRef = useRef(columns);
  columnsRef.current = columns;

  const metrics = useMemo(() => {
    const done = state.tasks.filter((t) => t.status === 'done');
    const wip = state.tasks.filter((t) => t.status === 'in_progress' || t.status === 'review').length;
    return {
      done: done.length,
      total: state.tasks.length,
      points: done.reduce((s, t) => s + t.points, 0),
      wip,
      wipLimit: 5,
      pct: state.tasks.length ? Math.round((done.length / state.tasks.length) * 100) : 0,
    };
  }, [state.tasks]);

  /* ------------------------------ reordering ----------------------------- */
  /** Insert `id` into `status` at `index` of the currently rendered `list` (dragged item excluded). */
  const moveTo = useCallback((id, status, index, list) => {
    const prev = list[index - 1], next = list[index];
    const order = prev && next ? (prev.order + next.order) / 2
      : prev ? prev.order + 100
      : next ? next.order - 100
      : 100;
    const task = tasksRef.current.find((t) => t.id === id);
    patch(id, { status, order });
    setLive(`${task?.title ?? 'Task'} moved to ${labelOf(status)}, position ${index + 1}`);
  }, [patch]);

  const handleDrop = useCallback((e, column) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain') || dragId;
    setDragId(null); setDropAt(null);
    if (!id) return;
    const target = dropAt?.col === column.id ? dropAt.index : column.items.length;
    const from = column.items.findIndex((t) => t.id === id);
    const index = from > -1 && from < target ? target - 1 : target;      // account for self removal
    moveTo(id, column.id, index, column.items.filter((t) => t.id !== id));
    setFocusId(id);
  }, [dragId, dropAt, moveTo]);

  /* ------------------------ card-level interactions ---------------------- */
  const cardHandlers = useMemo(() => ({
    key(e, task) {
      if (e.target.tagName === 'INPUT') return;                          // don’t hijack inline edit
      const cols = columnsRef.current;
      const column = cols.find((c) => c.id === task.status);
      const index = column.items.findIndex((t) => t.id === task.id);
      const ci = COLUMNS.findIndex((c) => c.id === task.status);

      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const next = COLUMNS[ci + (e.key === 'ArrowRight' ? 1 : -1)];
        if (!next) return;
        e.preventDefault();
        const list = cols.find((c) => c.id === next.id).items;
        moveTo(task.id, next.id, list.length, list);
        setFocusId(task.id);
      } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const target = index + (e.key === 'ArrowUp' ? -1 : 1);
        if (target < 0 || target >= column.items.length) return;
        moveTo(task.id, task.status, target, column.items.filter((t) => t.id !== task.id));
        setFocusId(task.id);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const neighbour = column.items[index + (e.key === 'ArrowUp' ? -1 : 1)];
        if (neighbour) setFocusId(neighbour.id);
      } else if (e.key === 'Enter') { e.preventDefault(); setEditingId(task.id); }
      else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); remove(task); }
      else if (e.key === ' ') {
        e.preventDefault();
        const priority = PRIORITIES[(PRIORITIES.indexOf(task.priority) + 1) % PRIORITIES.length];
        patch(task.id, { priority });
        setLive(`${task.title} priority ${priority}`);
      }
    },
    focus: (task) => setFocusId(task.id),
    edit: (task) => setEditingId(task.id),
    cancelEdit: () => setEditingId(null),
    rename: (task, title) => { setEditingId(null); if (title.trim() && title !== task.title) patch(task.id, { title: title.trim() }); },
    cyclePriority: (task) => patch(task.id, { priority: PRIORITIES[(PRIORITIES.indexOf(task.priority) + 1) % PRIORITIES.length] }),
    remove,
    dragStart: (e, task) => { e.dataTransfer.setData('text/plain', task.id); e.dataTransfer.effectAllowed = 'move'; setDragId(task.id); },
    dragEnd: () => { setDragId(null); setDropAt(null); },
    dragOver: (e, task, index) => {
      e.preventDefault(); e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      setDropAt({ col: task.status, index: index + (e.clientY > r.top + r.height / 2 ? 1 : 0) });
    },
  }), [moveTo, patch, remove]);

  /* --------------------------- global shortcuts -------------------------- */
  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(input|textarea)$/i.test(e.target.tagName) || e.target.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen((o) => !o); return; }
      if (e.key === 'Escape') { setPaletteOpen(false); setComposing(null); }
      if (typing) return;
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === 'n') { e.preventDefault(); setComposing('backlog'); }
      if (e.key === 't') setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setTheme]);

  const paletteActions = useMemo(() => [
    { id: 'new', label: 'New task in Backlog', hint: 'n', run: () => setComposing('backlog') },
    { id: 'theme', label: `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, hint: 't', run: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
    { id: 'high', label: 'Filter: high priority only', run: () => setFilters((f) => ({ ...f, priority: 'high' })) },
    { id: 'clear', label: 'Clear all filters', run: () => { setFilters({ priority: 'all', assignee: 'all' }); setQuery(''); } },
    { id: 'reload', label: 'Refetch board', run: load },
  ], [theme, setTheme, setFilters, load]);

  const filtersActive = filters.priority !== 'all' || filters.assignee !== 'all' || !!q;

  /* --------------------------------- render ------------------------------ */
  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden="true" />
          <div>
            <h1>FlowBoard</h1>
            <p className="sub">Sprint 24 · <span className="pill"><i className="dot" />{presence} viewing</span></p>
          </div>
        </div>

        <dl className="metrics">
          <div className="metric">
            <dt>Shipped</dt>
            <dd>{metrics.done}<small>/{metrics.total}</small></dd>
            <div className="bar"><span style={{ width: `${metrics.pct}%` }} /></div>
          </div>
          <div className={cx('metric', metrics.wip > metrics.wipLimit && 'over')}>
            <dt>Work in progress</dt>
            <dd>{metrics.wip}<small>/{metrics.wipLimit}</small></dd>
            <p className="note">{metrics.wip > metrics.wipLimit ? 'over limit — stop starting, start finishing' : 'within limit'}</p>
          </div>
          <div className="metric">
            <dt>Velocity</dt>
            <dd>{metrics.points}<small> pts</small></dd>
            <Sparkline data={state.velocity} />
          </div>
        </dl>

        <div className="head-actions">
          <button className="ghost" onClick={() => setPaletteOpen(true)}>
            Search & commands <kbd>⌘K</kbd>
          </button>
          <button className="ghost icon" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                  onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
            {theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </header>

      <section className="controls">
        <label className="search">
          <span className="sr-only">Filter tasks</span>
          <input ref={searchRef} type="search" value={query} placeholder="Filter tasks…  (press /)"
                 onChange={(e) => setQuery(e.target.value)} />
        </label>

        <label className="select">
          <span className="sr-only">Priority</span>
          <select value={filters.priority} onChange={(e) => setFilters((f) => ({ ...f, priority: e.target.value }))}>
            <option value="all">Any priority</option>
            {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>

        <label className="select">
          <span className="sr-only">Assignee</span>
          <select value={filters.assignee} onChange={(e) => setFilters((f) => ({ ...f, assignee: e.target.value }))}>
            <option value="all">Anyone</option>
            {state.people.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>

        {filtersActive && (
          <button className="ghost small" onClick={() => { setFilters({ priority: 'all', assignee: 'all' }); setQuery(''); }}>
            Clear filters ({visible.length} shown)
          </button>
        )}

        <ul className="feed" aria-label="Recent team activity">
          {feed.map((f) => <li key={f.key}>{f.text}</li>)}
        </ul>
      </section>

      <main className="board" aria-busy={state.status === 'loading'}>
        {state.status === 'loading' && COLUMNS.map((c) => (
          <div className="col" key={c.id}>
            <div className="col-head"><h2>{c.label}</h2></div>
            <div className="cards">{[68, 92, 54].map((h, i) => <div key={i} className="skeleton" style={{ height: h }} />)}</div>
          </div>
        ))}

        {state.status === 'error' && (
          <div className="panic" role="alert">
            <h2>Couldn’t load the board</h2>
            <p>{state.error}</p>
            <button onClick={load}>Try again</button>
          </div>
        )}

        {state.status === 'ready' && columns.map((column) => {
          const overLimit = column.wip && column.items.length > column.wip;
          return (
            <section key={column.id} className={cx('col', dropAt?.col === column.id && 'targeted')}
                     aria-label={`${column.label}, ${column.items.length} tasks`}>
              <div className="col-head">
                <h2>{column.label}</h2>
                <span className={cx('count', overLimit && 'over')} title={column.wip ? `WIP limit ${column.wip}` : undefined}>
                  {column.items.length}{column.wip ? `/${column.wip}` : ''}
                </span>
                <button className="ghost icon small" aria-label={`Add task to ${column.label}`}
                        onClick={() => setComposing(column.id)}>+</button>
              </div>

              {composing === column.id && (
                <form className="composer" onSubmit={(e) => {
                  e.preventDefault();
                  const title = e.currentTarget.title.value;
                  if (title.trim()) create({ title, status: column.id });
                  setComposing(null);
                }}>
                  <input name="title" autoFocus placeholder="What needs doing?" autoComplete="off"
                         onBlur={() => setComposing(null)}
                         onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setComposing(null); } }} />
                  <p className="hint">Enter to add · Esc to cancel</p>
                </form>
              )}

              <ul className="cards" onDragOver={(e) => {
                    e.preventDefault();
                    if (e.target === e.currentTarget) setDropAt({ col: column.id, index: column.items.length });
                  }}
                  onDrop={(e) => handleDrop(e, column)}>
                {column.items.map((task, i) => (
                  <Fragment key={task.id}>
                    {dropAt?.col === column.id && dropAt.index === i && <li className="drop" aria-hidden="true" />}
                    <Card task={task} index={i} on={cardHandlers}
                          focused={focusId === task.id} editing={editingId === task.id} dragging={dragId === task.id} />
                  </Fragment>
                ))}
                {dropAt?.col === column.id && dropAt.index === column.items.length && <li className="drop" aria-hidden="true" />}
                {!column.items.length && composing !== column.id && (
                  <li className="empty">{filtersActive ? 'No matches here' : 'Nothing yet — drop a card or press +'}</li>
                )}
              </ul>
            </section>
          );
        })}
      </main>

      <footer className="legend">
        <span><kbd>⌘K</kbd> commands</span><span><kbd>/</kbd> filter</span><span><kbd>n</kbd> new</span>
        <span><kbd>←</kbd><kbd>→</kbd> move column</span><span><kbd>⌥</kbd>+<kbd>↑</kbd><kbd>↓</kbd> reorder</span>
        <span><kbd>space</kbd> priority</span><span><kbd>enter</kbd> rename</span><span><kbd>del</kbd> delete</span>
      </footer>

      {paletteOpen && (
        <CommandPalette
          tasks={state.tasks}
          actions={paletteActions}
          onClose={() => setPaletteOpen(false)}
          onPickTask={(task) => { setFocusId(task.id); setLive(`${task.title} focused`); }}
        />
      )}

      <div className="toasts" role="region" aria-label="Notifications">
        {toasts.map((t) => (
          <div key={t.id} className={cx('toast', t.tone)} role="status">
            <p>{t.message}</p>
            {t.actionLabel && (
              <button onClick={() => { t.onAction?.(); dismiss(t.id); }}>{t.actionLabel}</button>
            )}
            <button className="x" aria-label="Dismiss" onClick={() => dismiss(t.id)}>×</button>
          </div>
        ))}
      </div>

      <p className="sr-only" aria-live="polite">{live}</p>
    </div>
  );
}

/* ================================= card ================================== */
const Card = memo(function Card({ task, index, focused, editing, dragging, on }) {
  const ref = useRef(null);
  useEffect(() => { if (focused && !editing) ref.current?.focus(); }, [focused, editing]);

  return (
    <li ref={ref} tabIndex={0} draggable={!editing}
        className={cx('card', dragging && 'dragging', task.pending && 'pending', `p-${task.priority}`)}
        aria-label={`${task.title}, ${task.priority} priority, ${task.assignee}, ${task.points} points`}
        onKeyDown={(e) => on.key(e, task)}
        onFocus={() => on.focus(task)}
        onDoubleClick={() => on.edit(task)}
        onDragStart={(e) => on.dragStart(e, task)}
        onDragEnd={on.dragEnd}
        onDragOver={(e) => on.dragOver(e, task, index)}>
      {editing ? (
        <form onSubmit={(e) => { e.preventDefault(); on.rename(task, e.currentTarget.title.value); }}>
          <input name="title" defaultValue={task.title} autoFocus autoComplete="off"
                 onFocus={(e) => e.target.select()} onBlur={on.cancelEdit}
                 onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); on.cancelEdit(); } }} />
          <p className="hint">Enter to save · Esc to cancel</p>
        </form>
      ) : (
        <h3>{task.title}</h3>
      )}

      <div className="meta">
        <button className={cx('badge', task.priority)} onClick={() => on.cyclePriority(task)}
                aria-label={`Priority ${task.priority}, click to change`}>{task.priority}</button>
        <span className="pts">{task.points} pts</span>
        <span className="avatar" title={task.assignee} style={{ '--h': hueOf(task.assignee) }}>
          {task.assignee.slice(0, 2)}
        </span>
        <button className="ghost icon small del" aria-label={`Delete ${task.title}`} onClick={() => on.remove(task)}>×</button>
      </div>
      {task.pending && <span className="saving" aria-hidden="true" />}
    </li>
  );
});

/* ============================ command palette ============================ */
function CommandPalette({ tasks, actions, onClose, onPickTask }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const restore = useRef(document.activeElement);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
    const prev = restore.current;
    return () => prev?.focus?.();
  }, []);

  const items = useMemo(() => {
    const n = q.trim().toLowerCase();
    const acts = actions.filter((a) => a.label.toLowerCase().includes(n)).map((a) => ({ ...a, kind: 'Command' }));
    const found = tasks
      .filter((t) => t.title.toLowerCase().includes(n) || t.assignee.toLowerCase().includes(n))
      .slice(0, 6)
      .map((t) => ({ id: t.id, label: t.title, hint: `${labelOf(t.status)} · ${t.assignee}`, kind: 'Task', run: () => onPickTask(t) }));
    return [...(n ? found : []), ...acts].slice(0, 9);
  }, [q, tasks, actions, onPickTask]);

  useEffect(() => setActive(0), [q]);

  const run = (item) => { item?.run?.(); onClose(); };

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <input ref={inputRef} value={q} placeholder="Jump to a task or run a command…"
               role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list"
               aria-activedescendant={items[active] ? `opt-${items[active].id}` : undefined}
               onChange={(e) => setQ(e.target.value)}
               onKeyDown={(e) => {
                 if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % items.length); }
                 if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + items.length) % items.length); }
                 if (e.key === 'Enter') { e.preventDefault(); run(items[active]); }
                 if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
               }} />
        <ul id="palette-list" role="listbox">
          {items.map((item, i) => (
            <li key={item.id} id={`opt-${item.id}`} role="option" aria-selected={i === active}
                className={cx(i === active && 'active')}
                onMouseEnter={() => setActive(i)} onMouseDown={() => run(item)}>
              <span className="kind">{item.kind}</span>
              <span className="label">{item.label}</span>
              {item.hint && <span className="hint">{item.hint}</span>}
            </li>
          ))}
          {!items.length && <li className="none">No results</li>}
        </ul>
      </div>
    </div>
  );
}

/* =============================== sparkline =============================== */
function Sparkline({ data = [], width = 92, height = 26 }) {
  if (data.length < 2) return null;
  const max = Math.max(...data, 1);
  const pts = data.map((d, i) => [(i / (data.length - 1)) * width, height - (d / max) * (height - 5) - 2]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const [lx, ly] = pts.at(-1);
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height}
         role="img" aria-label={`Tasks shipped per day: ${data.join(', ')}`}>
      <path className="area" d={`${line} L${width},${height} L0,${height} Z`} />
      <path className="line" d={line} />
      <circle cx={lx} cy={ly} r="2.5" />
    </svg>
  );
}