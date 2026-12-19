// What the tools need to know about the app under test. The only app-specific file besides context.md.
export const APP = {
  appUrl: process.env.APP_URL ?? 'http://127.0.0.1:3000',
  users: ['ana', 'ben', 'cara'],
  usersHelp: 'ana is an admin; ben and cara are members',
  cookieFor: (user) => `user=${user}`,
};
