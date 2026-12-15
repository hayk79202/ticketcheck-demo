import { NextResponse } from 'next/server';
import { findUser } from '@/lib/users';

export async function POST(req: Request) {
  const { userId } = (await req.json().catch(() => ({}))) as { userId?: string };
  const user = findUser(userId);
  if (!user) return NextResponse.json({ error: 'Unknown user' }, { status: 400 });
  const res = NextResponse.json({ user });
  res.cookies.set('user', user.id, { httpOnly: true, sameSite: 'lax', path: '/' });
  return res;
}
