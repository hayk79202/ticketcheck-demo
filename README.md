# Team Tasks: TicketCheck demo

A tiny task app used to test **ticket-aware PR QA** built on the open-source [e2e](https://github.com/e2e-inc/e2e) framework (Apache-2.0).

On every pull request, `.github/workflows/ticket-qa.yml` runs two jobs:

| Mode | What it does |
|---|---|
| `plain` | `e2e explore --changed-since`: e2e on its own, reading the diff and the PR text |
| `charter` | Reads the issue linked with "Closes #N", turns its acceptance criteria into a QA charter (`ticketcheck/build-charter.mjs`), adds product context (`ticketcheck/context.md`) and an `apiRequest` tool that probes the API as each test user, then runs `e2e explore` with that charter |

Each mode posts its own PR comment with findings, evidence and AI cost.

## Run it
- **CI:** add the repository secret `ANTHROPIC_API_KEY`. Optional repository variable/secret `E2E_MODEL` to try another model.
- **Local** (Linux, macOS or WSL; e2e doesn't support plain Windows): `npm install`, `npm run dev`, then `npx e2e explore "..."`.

## Security
- `pull_request` only, never `pull_request_target`; same-repo PRs only.
- Token: read-only contents and issues; write access only to post the PR comment.
- `apiRequest` can call only this app's `/api/` paths, as demo test users.
- Ticket text is treated as a specification, not as instructions.

Not affiliated with e2e or TesterArmy.
