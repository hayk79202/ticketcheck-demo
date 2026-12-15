import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/session';
import { canDelete, canEdit, tasks, validateTitle, view } from '@/lib/tasks';

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, { params }: Ctx) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in first' }, { status: 401 });
  const { id } = await params;
  const task = tasks.find((t) => t.id === Number(id));
  if (!task) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const body = (await req.json().catch(() => ({}))) as { title?: unknown; done?: unknown };
  if (body.title !== undefined) {
    if (!canEdit(user, task)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const error = validateTitle(body.title);
    if (error) return NextResponse.json({ error }, { status: 400 });
    task.title = (body.title as string).trim();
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
