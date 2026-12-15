import { cookies } from 'next/headers';
import { findUser, type User } from './users';

export async function currentUser(): Promise<User | undefined> {
  const store = await cookies();
  return findUser(store.get('user')?.value);
}
