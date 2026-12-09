# CLI and browser acceptance tests

The tests drive Chromium with Playwright and run the compiled Zorid CLI against the same Go API and PostgreSQL database. They create objects, fields, collections and saved views. Use a dedicated test workspace.

### Passkey and CLI sign-in

Install workspace dependencies with `bun install --frozen-lockfile` and Chromium with `bunx playwright install chromium` from `e2e`. Start the authenticated stack on a dedicated test database. Serve the production Web build and the authentication endpoints on the same localhost or HTTPS origin. The browser and the auth service must agree on the WebAuthn origin and relying party.

```sh
(cd cli && go build -o /tmp/zorid-e2e .)
ZORID_CLI=/tmp/zorid-e2e ZORID_WEB_URL=http://localhost:8088 bun run --cwd e2e test:auth
```

With the server set to `ZORID_SIGNUP_MODE=self-service`, the scenario uses separate virtual Chromium authenticators to register two accounts and verifies that passkey re-login restores each account's original actor and workspace. The first account persists a document body. The second account is denied access to the first workspace's metadata and body, and looking up the same object and block IDs in its own workspace returns 404. To test private first-use setup, start a fresh database in private mode and set `ZORID_BOOTSTRAP_CODE` for both the server and the test.

In both modes the scenario approves the compiled CLI's login request, creates an object with the saved CLI credentials, edits it in Web, and reads back the edit from the CLI. It then denies a second CLI profile and verifies that it cannot read the object. No user or agent token is required. Set `ZORID_API_URL` or `ZORID_AUTH_URL` when the CLI reaches those services at addresses other than the Web origin. Set `ZORID_SCREENSHOT_DIR` to retain desktop and narrow captures.

### Native device sign-in

Start a dedicated authenticated stack in self-service mode against a disposable database. The scenario creates a passkey with Chromium's virtual WebAuthn authenticator and uses two device reviews from the auth service's rate-limit window.

```sh
ZORID_WEB_URL=http://localhost:8088 bun run --cwd e2e test:native-signin
```

The desktop bridge fixture uses a controlled clock and device responses to check cancellation, polling backoff, and expiry. The Android bridge fixture uses the live auth service and workspace API to check denial, approval from a separate browser context, session restoration after reload, and revoking sign-out. The renderer hands the approved session to the Playwright host for in-memory storage and uses a short-lived JWT for API calls. The test checks cookies, web storage, markup, the address, and renderer logs for credential leaks. Native OS browser launching and secure storage require the platform acceptance runs.

### Google sign-in and account linking

Build with `bun run build:web`, then serve the build with `(cd web && bun x vite preview --port 4179)`. In another terminal, run `bun run --cwd e2e test:google-access`. You can point the scenario to another Web build with `ZORID_WEB_URL` and retain screenshots with `ZORID_SCREENSHOT_DIR`.

This scenario substitutes browser responses for Google, Better Auth, and the workspace API. It covers sign-in availability, failures and cancellation, resuming device approval with the original short code, and linking Google from account settings.

### Workspace scenarios

Install dependencies with `bun install`, then install Chromium with `cd e2e && bunx playwright install chromium`. Start PostgreSQL and the API. Use `bun run build:web` and serve the resulting Web build on localhost or HTTPS so the service worker supports the offline reload test. Configure Web to proxy to the same API as the CLI. Provision distinct writer credentials for a user and an agent in the same workspace and set `ZORID_USER_TOKEN` and `ZORID_AGENT_TOKEN` in the environment.

From the repository root, run the full suite with:

```sh
(cd cli && go build -o /tmp/zorid-e2e .)
ZORID_CLI=/tmp/zorid-e2e ZORID_API_URL=http://127.0.0.1:8080 \
  ZORID_WEB_URL=http://127.0.0.1:5173 ZORID_WORKSPACE=example \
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
| `test:block-editor` | Body persistence on documents, collections and saved views, plus slash menu, nested blocks, Chinese input, undo and rich blocks. |
| `test:column-editor` | Drag and slash column creation, Chinese composition, native and block selection, group undo preserving a peer edit, pointer and keyboard resizing, fresh-context persistence and narrow stacking. |
| `test:collaboration` | Live browser collaboration, both offline reconnect orders, offline reload and browser restart, agent editing during composition and conditional replacement. |
| `test:comments` | Page discussions and replies across two browsers, text anchors after edits and reload, deleted quotes, keyboard and touch interactions, and comments alongside a PDF fixture. |
| `test:workspace-layout` | Sidebar resize, collapse, persisted width and object order, keyboard palette preview and narrow layout. |
| `test:workspace-tabs` | Object links, per-tab history, keyboard switching, drag reorder, PDF page and document scroll restoration, reload, and narrow layout. Requires S3-compatible storage. |
| `test:page-icons` | Emoji, Lucide icons, image uploads, matching page/sidebar/tab icons, reload, and removal. Requires S3-compatible storage. |
| `test:inline-view` | Embedded query tabs, shared view IDs, pagination and block controls in the settings popover, grouping, title search, and results refreshed after CLI updates. |
| `test:search` | Keyword and bilingual semantic ranking, source jumps, index status/retry, edits and deletion, degraded search, and workspace isolation. |
| `test:sources` | Independent PDF embeds, exact page links after a separate upload, nested block links after move and deletion, and workspace isolation. |
| `test:files` | File drop and picker, PDF preview, mixed object listing, binary and exact source downloads, interrupted uploads, checksums and idempotent retries. |
| `test:offline-properties` | Structured property edits and conflict recovery after reconnecting. |
| `test:inline-view` | Inline view configuration, query results and persistence. |

Set `ZORID_SCREENSHOT` and `ZORID_MOBILE_SCREENSHOT` to PNG output paths to retain the knowledge scenario’s populated desktop and mobile views. The interaction, editor and layout audits write their captures to `ZORID_SCREENSHOT_DIR`, falling back to `ORCA_CHAT_SCRATCH_DIR` when available. They skip captures if neither variable is set.

The optional `bun run --cwd e2e service-restart.ts` scenario additionally requires `ZORID_API_BINARY` and `ZORID_DATABASE_URL`. It stops a dedicated API process, starts a fresh process, and compares the recovered text and block IDs in a fresh browser context.

The file and source scenarios require the API to have access to its configured S3-compatible storage. Set `ZORID_OTHER_WORKSPACE_TOKEN` to a valid token from a separate workspace to include the cross-workspace access checks. To capture the native PDF viewer at a narrow viewport, run the scenarios with `ZORID_HEADED=1` on a display or under `xvfb-run`.

The search scenario requires the API, search worker, Poppler and the real multilingual embedding service. Set `ZORID_OTHER_WORKSPACE` and `ZORID_OTHER_WORKSPACE_TOKEN` to include workspace isolation. In an isolated fixture, `ZORID_TEST_PDF_FAILURE_FILE` may point to a sentinel that makes the worker's extractor exit unsuccessfully, and `ZORID_TEST_EMBED_FAILURE_FILE` to a sentinel that makes the local embedding gateway return HTTP 503. The embedding sentinel contains `all` to fail every request or `passage` to fail only passage embeddings while queries stay available. The test toggles these files during the respective checks.

### Desktop sign-in

Build the Web renderer with `bun run build:web`. Start the authenticated Web and Go API against a dedicated test database with `ZORID_SIGNUP_MODE=self-service`. Run with Node.js 24 and the installed Chromium and Electron binaries. On Linux, use an unlocked system keyring for the encrypted persistence scenario. Prefix with `xvfb-run -a` if running without a display.

```sh
ZORID_WEB_URL=http://localhost:8088 ZORID_API_URL=http://localhost:8088 \
  bun run --cwd e2e test:desktop-auth
```

The test drives the Electron window and approves its device code in a separate Chromium browser using a virtual passkey. It verifies encrypted persistence through a restart and server-side token revocation on sign-out. On Linux, run with `ZORID_DESKTOP_AUTH_TEMPORARY=1` to test sign-in without a secure keyring, including the sign-in prompt after restarting. Set `ZORID_SCREENSHOT_DIR` to retain captures.

### Desktop PDF drag and drop

Run this scenario on a display, or prefix the command with `xvfb-run -a` on Linux. It uses the Electron dependency from the desktop workspace and Node.js 24 to drive the actual app window. Build the Web renderer with `bun run build:web` first. Start the API with S3-compatible storage and provision a dedicated workspace with writer credentials as above.

```sh
ZORID_WEB_URL=klac://app/ bun run --cwd e2e test:desktop-files
```

The scenario sends a PDF on disk through Chromium’s file drag input. It opens the PDF from the workspace object list and from an exact page-two source reference in a document, verifies the original SHA-256 through the CLI, and checks that dropping while offline followed by retry publishes exactly one file, even when the first successful upload loses its response. Set `ZORID_SCREENSHOT_DIR` to retain screenshots.

### Clean backup and restore

The restore acceptance run uses Bun, Go, PostgreSQL 16 client and server binaries, SeaweedFS 4.57 (`weed`), Poppler (`pdftotext`), and Playwright Chromium. Run it as an unprivileged user so PostgreSQL can initialize its test clusters. Start the repo's embedding service first. For Compose, set `ZORID_POSTGRES_PASSWORD` as in the [local setup](../README.md#啟動本機開發環境), then run `docker compose up -d --build --wait embedding`. Without Compose, install `backend/embedding/requirements.txt` in a Python virtual environment and run `python backend/embedding/server.py`. The default endpoint is `http://127.0.0.1:8274`.

```sh
bun install --frozen-lockfile
(cd e2e && bunx playwright install chromium)
ZORID_PG_BIN=/usr/lib/postgresql/16/bin bun scripts/test-search-restore.ts
```

The runner creates two PostgreSQL clusters and two S3 data directories under a temporary path and binds only to loopback. It verifies the initial fixture, archives PostgreSQL using `pg_dump`, and copies original bytes through S3. It restores both archives into the empty target services. It then clears derived search data, runs `zoridd search-rebuild`, and checks that object IDs and count, authorization, the nested block ID, the original digests of two independent PDF objects, and keyword and cross-language semantic source jumps are recovered in CLI and Web.

Set `ZORID_PG_BIN` and `ZORID_WEED_BINARY` when those tools are outside `PATH`. Set `ZORID_EMBEDDING_URL` to use an embedding service on another port, or `ZORID_KEEP_RESTORE_FIXTURE=1` to retain the temporary archives and logs. Add `ZORID_HEADED=1 ZORID_SCREENSHOT_DIR=/path/to/screenshots` on a display or under `xvfb-run` to capture the restored PDF at the matched page.
