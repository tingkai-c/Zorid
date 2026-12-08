# Zorid agent CLI

Build from this directory with Go 1.23 or later.

```sh
go build -o /tmp/zorid .
go test ./...
```

## Sign in

First-time login defaults to the local Compose server at `http://localhost:8088`. Later logins reuse the saved server URLs. Set `ZORID_API_URL` to choose a server and `ZORID_AUTH_URL` when Better Auth runs at a separate URL.

```sh
/tmp/zorid login
```

The CLI prints a verification link and code, and tries to open your browser from an interactive local terminal. Use the printed link over SSH, in headless environments, or with `zorid login --no-browser`. Sign in and approve the displayed code. The command prints the workspace and actor IDs as JSON when it completes. The CLI stores the session in `zorid/session.json` under your user configuration directory and exchanges it for a fresh API token on each command. Subsequent commands use the saved URLs and workspace by default. Run `zorid login` again when the session expires or you change servers.

## Agent credentials

Set `ZORID_API_URL`, `ZORID_WORKSPACE` and `ZORID_TOKEN` in the process environment to use an agent credential. An environment token takes precedence over a saved login. Pass `--workspace ID` after a resource subcommand to select a different workspace. Existing `KLAC_API_URL`, `KLAC_WORKSPACE`, and `KLAC_TOKEN` settings also work when the corresponding `ZORID_*` variable is unset or empty.

```sh
/tmp/zorid object create --title '小林' --key 'import-contact-1'
/tmp/zorid object get --id OBJECT_ID
/tmp/zorid object update --id OBJECT_ID --title '林同學' --version 1 --key 'rename-contact-1'
```

The create response includes the object ID. Use the version from the latest read when updating. A retry of a write must use the original payload and key. A new write gets a new key.

Successful object operations return JSON on stdout and exit with status 0. API and transport failures return status 1. Argument and configuration errors return status 2. Errors are JSON on stderr with `error.code` and `error.message`.

## Workspace fields and collections

Create or look up a field definition, then use its returned ID as the key of an Object's property value. A title and an Object ID work before assigning any collection. The field types are `text`, `number`, `date`, `boolean` and `reference`; pass `--multiple` to allow a list of values.

```sh
zorid property list
zorid property create --name '班級' --type text --key define-class
zorid property rename --id FIELD_ID --name '目前班級' --version 1 --key rename-class
zorid object update --id LIN_ID --properties '{"FIELD_ID":"資工二甲"}' --version 1 --key set-class
zorid object create --kind collection --title '同學' --key create-classmates
zorid object update --id COLLECTION_ID --columns '["FIELD_ID"]' --version 1 --key show-class-column
zorid object update --id LIN_ID --collections '["COLLECTION_ID"]' --version 2 --key join-classmates
zorid object get --id LIN_ID
```

Replace example IDs with IDs returned by your workspace. Use the latest returned version for every update. `--properties` patches only the supplied fields; set a field to JSON `null` to clear it. References use the target Object's ID (or an array for a multi-value reference). `--collections` and `--columns` each replace the complete supplied list, so include existing IDs you intend to keep. The order of `--columns` determines display order. To list the members of a collection, run a query with its `collectionId`.

## Queries and saved views

A query is an object with optional `collectionId`, `kind`, `filters` and `sort`. Filters use field IDs, a supported operator and a JSON value. The API checks workspace, field type and operator compatibility. Result pages contain `items` and `nextOffset`; pass the returned offset with the same query and page size to continue.

```sh
zorid query run --json '{"collectionId":"COLLECTION_ID"}' --limit 10 --offset 0

query='{"filters":[{"propertyId":"ASSIGNEE_FIELD","op":"eq","value":"LIN_ID"},{"propertyId":"STATUS_FIELD","op":"eq","value":"進行中"}],"sort":[{"propertyId":"DUE_FIELD","direction":"asc"}]}'
zorid query run --json "$query"
zorid view create --title '小林進行中的任務' --query "$query" --layout table --columns '["DUE_FIELD"]' --key save-view
zorid view get --id VIEW_ID
zorid view run --id VIEW_ID --limit 10
zorid view update --id VIEW_ID --title '小林的任務列表' --query "$query" --layout list --columns '[]' --version 1 --key revise-view
```

Use `eq` for a single field value, `contains` for an item in a multi-value field or a substring of single text, and `gte`/`lte` for single dates and numbers. Re-run a saved View to see current matches.

## Document blocks

List the Object's blocks in document order to find their stable IDs, or use **複製區塊 ID** in the editor. Each list item includes an ID, type, plain text and nesting depth. Depth starts at zero for top-level blocks.

```sh
zorid block list --object OBJECT_ID
zorid block get --id OBJECT_ID --block BLOCK_ID
zorid block edit --id OBJECT_ID --block BLOCK_ID --operation insertAfter --text '會議摘要' --key insert-summary
zorid block edit --id OBJECT_ID --block BLOCK_ID --operation replace --expected-text '原文' --text '修訂文字' --key revise-paragraph
```

`insertAfter` returns the newly created sibling. `append` adds text to the selected text block. `replace` requires the exact text from your read, including whitespace and newlines. When the API returns `block_conflict`, read the block again and submit the revised operation with a new key.

### Source references

```sh
zorid block edit --id NOTE_ID --operation appendSource --key cite-pdf-page \
  --source '{"workspaceId":"WORKSPACE_ID","objectId":"FILE_ID","versionId":"VERSION_ID","page":3}'
```

`appendSource` adds a source block to the end of the note, including in an empty note. Pass `--block` to insert it after an existing block. The destination and source must be in the same workspace. Use `versionId` from `file versions` to pin a file version. Add `page` to identify a page in that version, or use `blockId` instead of version fields to cite a block in the source Object. To cite the entire Object, supply only `workspaceId` and `objectId`.

The edit response returns the newly created source block. `block get` and `block list` return its structured reference in `source`.

## Files

```sh
zorid file upload --file ./report.pdf --key import-report
zorid file list --limit 20
zorid file get --id FILE_ID
zorid file upload --id FILE_ID --file ./revised.pdf --key revise-report
zorid file versions --id FILE_ID
zorid file download --id FILE_ID --out ./latest.pdf
zorid file download --id FILE_ID --version VERSION_ID --out ./original.pdf
```

The first upload returns the File Object ID and its current file version. Supply that Object ID with `--id` to publish another version of the same file. The CLI computes SHA-256 and detects the media type from the file bytes. Use `--content-type` to supply a specific media type. If a request is interrupted, retry with the same file and key.

`file download` fetches the current version by default. Use a version ID from `file versions` to retrieve an earlier version. The CLI verifies the digest before publishing the local file at `--out` and reports its path, byte count, and SHA-256 as JSON.

## Search

```sh
zorid search run --query '如何檢查離線備援？' --limit 5
zorid search run --query 'CS-101' --kind file
zorid search jobs --limit 20
zorid search retry --id JOB_ID --key retry-index-1
```

Search combines keyword matches and semantic matches when compatible index vectors and the embedding service are available. When `semanticAvailable` is false, the response still includes any keyword matches. Each item contains an excerpt in `text` and a structured address in `source` that can identify an Object, block, or specific file version and page.

`search jobs` reports document indexing and file extraction status. Use the returned `id` to queue a failed or completed job again. Use `nextOffset` with `--offset` to read the next page.
