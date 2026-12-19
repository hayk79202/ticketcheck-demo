import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/session';
import { canDelete, canEdit, tasks, validateDue, validateTitle, view } from '@/lib/tasks';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const { id } = await params;
  const task = tasks.find((t) => t.id === Number(id));
  if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { title?: unknown; done?: unknown; due?: unknown };
  if (body.title !== undefined || body.due !== undefined) {
    if (!canEdit(user, task)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    // Check everything first, so a refused request changes nothing.
    const error = (body.title !== undefined ? validateTitle(body.title) : null) ?? validateDue(body.due);
    if (error) return NextResponse.json({ error }, { status: 400 });
    if (body.title !== undefined) task.title = (body.title as string).trim();
    if (body.due !== undefined) task.due = (body.due as string) || null;
  }
  if (typeof body.done === 'boolean') task.done = body.done;
  return NextResponse.json(view(user, task));
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const { id } = await params;
  const index = tasks.findIndex((t) => t.id === Number(id));
  if (index === -1) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!canDelete(user, tasks[index])) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  tasks.splice(index, 1);
  return new NextResponse(null, { status: 204 });
}
