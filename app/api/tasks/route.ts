import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/session';
import { cleanNote, nextId, search, tasks, validateDue, validateNote, validateTitle, view } from '@/lib/tasks';

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const q = new URL(req.url).searchParams.get('q') ?? '';
  return NextResponse.json(search(tasks, q).map((t) => view(user, t)));
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { title?: unknown; due?: unknown; note?: unknown };
  const note = cleanNote(body.note);
  const error = validateTitle(body.title) ?? validateDue(body.due) ?? validateNote(note);
  if (error) return NextResponse.json({ error }, { status: 400 });
  const task = {
    id: nextId(),
    title: (body.title as string).trim(),
    due: (body.due as string) || null,
    done: false,
    ownerId: user.id,
    ...(note ? { note } : {}),
  };
  tasks.push(task);
  return NextResponse.json(view(user, task), { status: 201 });
}
