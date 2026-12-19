# tududi: product context for the QA agent

- A personal task manager. Every user has their own areas, projects, tasks, notes, tags and inbox. Projects can belong to an area; tasks can belong to a project.
- Pages: /today, /upcoming, /tasks?status=active, /task/<uid>, /projects, /project/<uid>, /areas, /notes, /inbox, /tags, /habits, /calendar.
- API: GET /api/tasks?type=all, POST /api/task, GET, PATCH and DELETE /api/task/<uid>; GET /api/projects, POST /api/project; GET and POST /api/areas; GET /api/inbox. Created things have a number `id` and a text `uid`; addresses use the `uid`, links between things (`project_id`, `area_id`) use the `id`.
- Typing in the box at the top or on the Inbox page adds an inbox item, task, note or project.
- The app starts with no tasks, projects or areas. Creating, editing and deleting test data is fine.
