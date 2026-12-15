export type Role = 'admin' | 'member';
export type User = { id: string; name: string; role: Role };

export const USERS: User[] = [
  { id: 'ana', name: 'Ana (admin)', role: 'admin' },
  { id: 'ben', name: 'Ben (member)', role: 'member' },
  { id: 'cara', name: 'Cara (member)', role: 'member' },
];

export function findUser(id: string | undefined): User | undefined {
  return USERS.find((u) => u.id === id);
}
