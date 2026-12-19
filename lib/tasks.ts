import type { User } from './users';

export type Task = { id: number; title: string; due: string | null; done: boolean; ownerId: string; note?: string };

const g = globalThis as unknown as { __tasks?: Task[]; __nextId?: number };
g.__tasks ??= [
  { id: 1, title: 'Write release notes', due: null, done: false, ownerId: 'ana' },
  { id: 2, title: 'Fix login page typo', due: null, done: true, ownerId: 'ben' },
  { id: 3, title: 'Prepare Demo for client', due: null, done: false, ownerId: 'cara' },
];
g.__nextId ??= 4;
export const tasks = g.__tasks;
export function nextId(): number {
  return g.__nextId!++;
}

export const TITLE_MAX = 80;
export const NOTE_MAX = 200;

/** Returns an error message, or null when the title is valid. */
export function validateTitle(title: unknown): string | null {
  if (typeof title !== 'string' || title.trim().length === 0) return 'Title is required';
  if (title.trim().length > TITLE_MAX) return `Title must be at most ${TITLE_MAX} characters`;
  return null;
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Due date is optional; when given it must be after today (YYYY-MM-DD). */
export function validateDue(due: unknown): string | null {
  if (due === null || due === undefined || due === '') return null;
  if (typeof due !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return 'Due date must be YYYY-MM-DD';
  if (due <= todayISO()) return 'Due date must be in the future';
  return null;
}

export function canEdit(user: User, task: Task): boolean {
  return user.role === 'admin' || task.ownerId === user.id;
}

export function canDelete(user: User, task: Task): boolean {
  return user.role === 'admin' || task.ownerId === user.id;
}

export function search(list: Task[], q: string): Task[] {
  if (!q) return list;
  return list.filter((t) => t.title.includes(q));
}

export function view(user: User, t: Task) {
  return { ...t, canEdit: canEdit(user, t), canDelete: canDelete(user, t) };
}

/** The note is optional; spaces around it are removed. */
export function cleanNote(note: unknown): string {
  return typeof note === 'string' ? note.trim().slice(0, NOTE_MAX) : '';
}

/** Returns an error message, or null when the note is valid. */
export function validateNote(note: string): string | null {
  return note.length > NOTE_MAX ? `Note must be at most ${NOTE_MAX} characters` : null;
}
