# CLI and browser acceptance tests

The tests drive Chromium with Playwright and run the compiled Klac CLI against the same Go API and PostgreSQL database. They create objects, fields, collections and saved views. Use a dedicated test workspace.

Install dependencies with `bun install`, then install Chromium with `cd e2e && bunx playwright install chromium`. Start PostgreSQL, the API and Web. Configure Web to proxy to the same API as the CLI. Provision distinct writer credentials for a user and an agent in the same workspace and set `KLAC_USER_TOKEN` and `KLAC_AGENT_TOKEN` in the environment.

From the repository root, run the full suite with:

```sh
(cd cli && go build -o /tmp/klac-e2e .)
KLAC_CLI=/tmp/klac-e2e KLAC_API_URL=http://127.0.0.1:8080 \
  KLAC_WEB_URL=http://127.0.0.1:5173 KLAC_WORKSPACE=example \
  bun run --cwd e2e test
```

To run one scenario, replace `test` with the relevant script.

| Script | Coverage |
| --- | --- |
| `test:objects` | Idempotent CLI creation, Web title edits and CLI updates visible after Web reload. |
| `test:knowledge` | Inline field creation, duplicate names with distinct IDs, one person in two collections, reference filters, stable pagination and saved views after a rename or task update. Includes result navigation with the keyboard at 390 × 844. |
| `test:interactions` | Browser interaction states, keyboard focus and reduced motion. |
| `test:view-editor` | Query construction, editing saved views, table/list layouts and recovery from errors. |
| `test:metadata-editor` | Property and collection editing through Web. |

Set `KLAC_SCREENSHOT` and `KLAC_MOBILE_SCREENSHOT` to PNG output paths to retain the knowledge scenario’s populated desktop and mobile views. The interaction audit writes its captures to `KLAC_SCREENSHOT_DIR`, falling back to `ORCA_CHAT_SCRATCH_DIR` when available. It skips captures if neither variable is set.
