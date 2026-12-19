'use client';

import { useEffect, useState, type FormEvent } from 'react';

type Row = { id: number; title: string; due: string | null; done: boolean; ownerId: string; canEdit: boolean; canDelete: boolean; important?: boolean };
const USERS = [
  { id: 'ana', name: 'Ana (admin)' },
  { id: 'ben', name: 'Ben (member)' },
  { id: 'cara', name: 'Cara (member)' },
];

export default function Home() {
  const [userId, setUserId] = useState('');
  const [tasks, setTasks] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [error, setError] = useState('');

  async function load(query = q) {
    const res = await fetch(`/api/tasks?q=${encodeURIComponent(query)}`);
    if (res.ok) {
      const data: Row[] = await res.json();
      setTasks(data);
    }
  }

  async function signIn(id: string) {
    setUserId(id);
    if (!id) return setTasks([]);
    await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: id }) });
    await load();
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    setError('');
    const res = await fetch('/api/tasks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, due: due || null }),
    });
    if (!res.ok) return setError((await res.json()).error ?? 'Something went wrong');
    setTitle('');
    setDue('');
    await load();
  }

  async function toggle(t: Row) {
    const res = await fetch(`/api/tasks/${t.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ done: !t.done }),
    });
    if (res.ok) {
      const updated: Row = await res.json();
      setTasks((list) => list.map((x) => (x.id === t.id ? updated : x)));
    }
  }

  async function mark(t: Row) {
    const res = await fetch(`/api/tasks/${t.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ important: !t.important }),
    });
    if (!res.ok) return setError((await res.json()).error ?? 'Something went wrong');
    await load();
  }

  async function rename(t: Row) {
    const next = window.prompt('New title', t.title);
    if (next === null) return;
    const res = await fetch(`/api/tasks/${t.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: next }),
    });
    if (!res.ok) return setError((await res.json()).error ?? 'Something went wrong');
    await load();
  }

  async function remove(t: Row) {
    const res = await fetch(`/api/tasks/${t.id}`, { method: 'DELETE' });
    if (!res.ok) return setError((await res.json()).error ?? 'Something went wrong');
    await load();
  }

  useEffect(() => {
    if (userId) void load(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  return (
    <main>
      <h1>Team Tasks</h1>
      <label>
        Signed in as{' '}
        <select aria-label="User" value={userId} onChange={(e) => void signIn(e.target.value)}>
          <option value="">Choose a user</option>
          {USERS.map((u) => (
            <option key={u.id} value={u.id}>{u.name}</option>
          ))}
        </select>
      </label>

      {userId && (
        <>
          <form onSubmit={add} style={{ margin: '1rem 0', display: 'flex', gap: 8 }}>
            <input aria-label="Title" placeholder="New task title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <input aria-label="Due date" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
            <button type="submit">Add task</button>
          </form>
          {error && <p role="alert" style={{ color: 'crimson' }}>{error}</p>}
          <input aria-label="Search" placeholder="Search tasks" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul>
            {tasks.map((t) => (
              <li key={t.id} style={{ margin: '0.5rem 0' }}>
                <label>
                  <input type="checkbox" checked={t.done} onChange={() => void toggle(t)} />{' '}
                  <span style={{ textDecoration: t.done ? 'line-through' : 'none' }}>{t.title}</span>
                </label>
                {t.due && <small> · due {t.due}</small>}
                <small> · owner {t.ownerId}</small>
                {t.important && <small> · important</small>}
                {t.canEdit && <button onClick={() => void mark(t)} style={{ marginLeft: 8 }}>{t.important ? 'Remove mark' : 'Mark important'}</button>}
                {t.canEdit && <button onClick={() => void rename(t)} style={{ marginLeft: 8 }}>Rename</button>}
                {t.canDelete && <button onClick={() => void remove(t)} style={{ marginLeft: 8 }}>Delete</button>}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
