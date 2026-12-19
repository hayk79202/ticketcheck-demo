import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/session';
import { nextId, tasks, view } from '@/lib/tasks';

type Ctx = { params: Promise<{ id: string }> };

/** Adds a new open task with the same title and due date. */
export async function POST(_req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const { id } = await params;
  const task = tasks.find((t) => t.id === Number(id));
  if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const copy = { ...task, id: nextId(), done: false };
  tasks.push(copy);
  return NextResponse.json(view(user, copy), { status: 201 });
}
