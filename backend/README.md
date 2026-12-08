# Klac Object API

Run the following commands from `backend/` with Go 1.23+ and a dedicated PostgreSQL database. Set `KLAC_DATABASE_URL` to its connection URL. The migration command creates the tables in the current schema and can run repeatedly.

```sh
go run . migrate
go run . provision -workspace demo -actor alice -kind user -role writer
go run . provision -workspace demo -actor assistant -kind agent -role writer
go run . serve
```

Provisioning is a database administrator operation. Each invocation issues a fresh random bearer token as JSON on stdout. Store the token for its intended client. Postgres stores the token hash and workspace membership. A repeated provision for the same actor and workspace updates its membership role for all its tokens. Supported roles are `reader` and `writer`. To revoke a workspace actor's tokens, delete its rows from `credentials`. Use `KLAC_ADDR` to override the default listen address `127.0.0.1:8080`; serve a public endpoint behind TLS.

## HTTP contract

Authenticate each request with `Authorization: Bearer <token>`. POST and PATCH additionally require an `Idempotency-Key`. Retry the same operation with the same key. Each successful response contains `id`, `workspaceId`, `title`, and the positive integer `version`.

| Method | Path | JSON body | Status |
| --- | --- | --- | --- |
| POST | /v1/workspaces/{workspace}/objects | `{"title":"小林"}` | 201 |
| GET | /v1/workspaces/{workspace}/objects/{id} | | 200 |
| PATCH | /v1/workspaces/{workspace}/objects/{id} | `{"title":"小林同學","version":1}` | 200 |

On error, inspect `error.code` and `error.message`. A stale object version returns `409 version_conflict`; read the latest object before resubmitting an edit. A reused key with a different request returns `409 idempotency_conflict`. Operation keys are scoped to actor and workspace. A successful update atomically records the actor, workspace, object, request fingerprint and original response in `object_operations`.

## Verification

Use a disposable PostgreSQL connection URL with schema creation privileges. The integration test creates an isolated schema, exercises the HTTP handler and cleans up the schema on exit.

```sh
KLAC_TEST_DATABASE_URL="$KLAC_DATABASE_URL" go test -count=1 -race ./...
go vet ./...
```
