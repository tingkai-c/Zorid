# Zorid Object API

Run the following commands from `backend/` with Go 1.23+ and a dedicated PostgreSQL database. Set `ZORID_DATABASE_URL` to its connection URL. The migration command creates the tables in the current schema and can run repeatedly. The server accepts existing `KLAC_*` environment settings when the corresponding `ZORID_*` setting is unset or empty.

```sh
go run . migrate
go run . provision -workspace demo -actor alice -kind user -role writer
go run . provision -workspace demo -actor assistant -kind agent -role writer
go run . serve
```

Provisioning is a database administrator operation. Each invocation issues a fresh random bearer token as JSON on stdout. Store the token for its intended client. Postgres stores the token hash and workspace membership. A repeated provision for the same actor and workspace updates its membership role for all its tokens. Supported roles are `reader` and `writer`. To revoke a workspace actor's tokens, delete its rows from `credentials`. Use `ZORID_ADDR` to override the default listen address `127.0.0.1:8080`; serve a public endpoint behind TLS.

## HTTP contract

Authenticate each request with `Authorization: Bearer <token>`. POST and PATCH additionally require an `Idempotency-Key`. Retry the same operation with the same key. Each successful object response contains `id`, `workspaceId`, `title`, and the positive integer `version`.

To enable sign-in, set `ZORID_AUTH_ISSUER` to the public Auth origin and `ZORID_AUTH_JWKS_URL` to the Auth service's JWKS endpoint. The API checks the JWT audience against `ZORID_AUTH_AUDIENCE` when set and against the issuer otherwise. Call `GET /v1/me` with an Auth JWT to initialize the user's personal workspace and retrieve its `workspaceId` and the user's `actorId`. Use the JWT on workspace routes with that workspace ID. Provisioned bearer tokens also work on their assigned workspace routes.

| Method | Path | JSON body | Status |
| --- | --- | --- | --- |
| POST | /v1/workspaces/{workspace}/objects | `{"title":"小林"}` | 201 |
| GET | /v1/workspaces/{workspace}/objects/{id} | | 200 |
| PATCH | /v1/workspaces/{workspace}/objects/{id} | `{"title":"小林同學","version":1}` | 200 |

On error, inspect `error.code` and `error.message`. A stale object version returns `409 version_conflict`; read the latest object before resubmitting an edit. A reused key with a different request returns `409 idempotency_conflict`. Operation keys are scoped to actor and workspace. A successful update atomically records the actor, workspace, object, request fingerprint and original response in `object_operations`.

## Verification

Use a disposable PostgreSQL connection URL with schema creation privileges. The integration test creates an isolated schema, exercises the HTTP handler and cleans up the schema on exit.

```sh
ZORID_TEST_DATABASE_URL="$ZORID_DATABASE_URL" go test -count=1 -race ./...
go vet ./...
```

## Workspace properties and collections

Paths below are relative to `/v1/workspaces/{workspace}`. All writes require an operation-specific `Idempotency-Key`. Field IDs are generated UUIDs. Keep them when editing names, configuring columns or compiling queries.

| Operation | Request | Response |
|---|---|---|
| GET /properties | — | `{items: [...]}` with ID, name, valueType, multiple and version per field |
| POST /properties | `{"name":"班級","valueType":"text","multiple":false}` | Created definition |
| PATCH /properties/{id} | `{"name":"目前班級","version":1}` | Renamed definition |
| POST /objects | `{"title":"同學","kind":"collection"}` | Collection Object |
| POST /databases | `{"title":"任務"}` | Saved table view with `query.collectionId` pointing to its newly created empty collection |
| PATCH /objects/{id} | `{"version":1,"properties":{"<field UUID>":"資工二甲"}}` | Updated Object |
| PATCH /objects/{id} | `{"version":2,"collections":["<collection UUID>"]}` | Updated membership list |
| PATCH /objects/{collection ID} | `{"version":1,"columns":["<field UUID>"]}` | Updated ordered columns |

Text, number, boolean, ISO calendar date (`YYYY-MM-DD`), and reference fields accept a single typed value or an array according to `multiple`. Null clears a field. Reference values contain Object IDs in the same workspace. Patches merge the provided property keys and replace any supplied columns or collections array. The server validates and applies the entire patch atomically, advancing the Object version once.

Saved view requests to `POST /views` and `PATCH /views/{id}` accept a workspace property UUID in `groupBy`. Send `null` to clear grouping or omit the field on PATCH to keep the current grouping. Clients group rows from the current results page using the saved property.

## Object body synchronization

Run `bun install` at the repository root before serving body routes. The Go process runs the workspace's Bun helper to validate Yjs updates, create checkpoints and apply block operations to the same body format as the browser. By default it resolves `cli/document.ts` from the repository root or `backend/`. Set `ZORID_DOCUMENT_HELPER` to the helper's absolute path when running from another directory. Set `ZORID_BUN_BINARY` to select a Bun executable outside the process's PATH.

These paths are relative to `/v1/workspaces/{workspace}/objects/{id}/document`. Readers can fetch document bodies and blocks. Writers can also submit updates and block edits.

| Operation | Request | Response |
| --- | --- | --- |
| GET / | Optional query parameter `after`, default 0 | `{id, through, checkpoint?, updates: [{sequence, update}]}` |
| POST /updates | `{update}` | `{id, sequence}` |
| GET /blocks | | `{id, sequence, items: [{id, type, text, depth}]}` in document order |
| GET /blocks/{block} | | `{id, sequence, block: {id, type, text}}` |
| POST /blocks/{block} | `{operation, text, expectedText?}` | `{id, sequence, block: {id, type, text}}` |

Use the document URL without a trailing slash. Each `update` is a standard base64-encoded Yjs V1 binary payload. Apply a checkpoint first when present, followed by the returned updates. Commit `through` locally only after persisting those bytes. A fresh document starts at 0. Updates, checkpoints and receipts commit atomically in PostgreSQL. Clients can retry the same request with its original idempotency key. Sending identical update bytes for the same document also reuses the previous sequence. Every 32 committed updates, the service checkpoints the encoded updates, including any waiting on dependencies. The log retains the prior updates for deduplication and history.

Text edits support `append`, `replace` and `insertAfter`. The service compares provided `expectedText` with the latest block text under the document lock. `replace` always requires this condition, and a mismatch returns `409 block_conflict`. For `insertAfter` the response describes the new sibling. The operation receipt records the authenticated actor, document and resulting sequence.

To add a citation, send `{"operation":"appendSource","source":{"workspaceId":"demo","objectId":"<file UUID>","versionId":"<version UUID>","page":3}}` to `POST /blocks`. This appends a source block even in an empty note. To insert after a specific block, send the same payload to `POST /blocks/{block}`. Both routes require an idempotency key. Read and list responses include the structured `source` field for these blocks.

For a document block, supply its stable `blockId` in place of the file version and page. To reference an entire Object, supply only its workspace and Object IDs. PDF page references are one-based and require a specific file version.

## File objects

File routes use the same workspace prefix and bearer credentials as objects. To list files, use the paginated query endpoint with `{"query":{"kind":"file"}}`.

| Method and path | Result |
| --- | --- |
| POST /files | Creates a standalone file Object |
| GET /files/{id} | Object metadata with its current version, or null for an empty file Object |
| GET /files/{id}?version={versionId} | Resolves metadata for a pinned source |
| GET /files/{id}/content | Downloads the current version |
| GET /files/{id}/versions/{versionId}/content | Downloads the exact immutable version |

For an upload, send the raw file bytes (up to 32 MiB), a media type in `Content-Type`, a percent-encoded filename in `X-Zorid-Filename`, the SHA-256 hex digest in `X-Zorid-SHA256`, and an `Idempotency-Key`. Reuse the key after a lost response. Uploads also accept the legacy `X-Klac-Filename` and `X-Klac-SHA256` headers. Downloads include the digest under both header names, `X-Zorid-SHA256` and `X-Klac-SHA256`. Notes can link directly to the file Object or a specific PDF page. The storage endpoint, private bucket and credentials are configured as shown in the [local development guide](../README.md).

## Workspace search

Use `GET /v1/workspaces/{workspace}/search?q=…` with the same bearer token as the object API. Matches include their source reference. Exact titles take priority, and reciprocal rank fusion combines case-insensitive substring matches with multilingual E5 passage similarity. PostgreSQL scores candidate vectors in the authorized workspace using exact cosine similarity. Query cost grows with the number of indexed passages.

The API runs the indexing worker by default. To run it separately, start the API with `ZORID_SEARCH_WORKER=off` and run `go run ./backend search-worker` with the same database, object storage, Bun document helper and embedding configuration. The default embedding endpoint is `http://127.0.0.1:8274`. Set `ZORID_EMBEDDING_URL` on both processes for another address. The file worker uses Poppler's `pdftotext`. The first model download requires network access. Embedding inference runs locally.

Run `go run ./backend search-rebuild -workspace demo` to clear that workspace's derived search data and queue a rebuild from original documents and file versions. Use `zorid search jobs` to monitor progress. The CLI's `search retry` command and the Web indexing panel can requeue individual jobs.
