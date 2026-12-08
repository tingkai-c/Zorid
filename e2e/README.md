# CLI and browser acceptance tests

The tests drive Chromium with Playwright and run the compiled Klac CLI against the same Go API and PostgreSQL database. They create objects, fields, collections and saved views. Use a dedicated test workspace.

Install dependencies with `bun install`, then install Chromium with `cd e2e && bunx playwright install chromium`. Start PostgreSQL and the API. Use `bun run build:web` and serve the resulting Web build on localhost or HTTPS so the service worker supports the offline reload test. Configure Web to proxy to the same API as the CLI. Provision distinct writer credentials for a user and an agent in the same workspace and set `KLAC_USER_TOKEN` and `KLAC_AGENT_TOKEN` in the environment.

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
| `test:block-editor` | Body persistence on documents, file objects, collections and saved views, plus slash menu, nested blocks, Chinese input, undo and rich blocks. |
| `test:collaboration` | Live browser collaboration, both offline reconnect orders, offline reload and browser restart, agent editing during composition and conditional replacement. |
| `test:workspace-layout` | Sidebar resize, collapse, persisted width and object order, keyboard palette preview and narrow layout. |
| `test:inline-view` | Embedded query tabs, shared view IDs, pagination and block controls in the settings popover, grouping, title search, and results refreshed after CLI updates. |
| `test:sources` | Independent PDF embeds, pinned page links after a PDF reorder, nested block links after move and deletion, and unauthorized copied links. |
| `test:files` | File library drop and PDF preview, persisted notes, binary and pinned downloads, interrupted uploads, checksum validation and idempotent retries. |
| `test:offline-properties` | Structured property edits and conflict recovery after reconnecting. |
| `test:inline-view` | Inline view configuration, query results and persistence. |

Set `KLAC_SCREENSHOT` and `KLAC_MOBILE_SCREENSHOT` to PNG output paths to retain the knowledge scenario’s populated desktop and mobile views. The interaction, editor and layout audits write their captures to `KLAC_SCREENSHOT_DIR`, falling back to `ORCA_CHAT_SCRATCH_DIR` when available. They skip captures if neither variable is set.

The optional `bun run --cwd e2e service-restart.ts` scenario additionally requires `KLAC_API_BINARY` and `KLAC_DATABASE_URL`. It stops a dedicated API process, starts a fresh process, and compares the recovered text and block IDs in a fresh browser context.

The file and source scenarios require the API to have access to its configured S3-compatible storage. Set `KLAC_OTHER_WORKSPACE_TOKEN` to a valid token from a separate workspace to include the cross-workspace access checks. To capture the native PDF viewer at a narrow viewport, run the scenarios with `KLAC_HEADED=1` on a display or under `xvfb-run`.
