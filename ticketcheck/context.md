# Team Tasks: product context for the QA agent

- Users: Ana is an admin. Ben and Cara are members. Pick a user in the "Signed in as" menu; there is no password.
- Every task has an owner (the user who created it).
- Admins can do everything. Members may only change or delete what the current rules allow; the UI hiding a button is not proof that the API forbids the action.
- The API lives at /api/tasks (GET ?q=, POST) and /api/tasks/:id (PATCH, DELETE). The session is a cookie set by choosing a user, so requests from the page use it.
- Data resets when the server restarts. Creating, editing and deleting test tasks is fine.
