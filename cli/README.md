# Klac agent CLI

Build from this directory with Go 1.23 or later.

```sh
go build -o /tmp/klac .
go test ./...
```

Set `KLAC_API_URL` to the API base URL and `KLAC_WORKSPACE` to the workspace ID. Supply the actor credential through `KLAC_TOKEN` in the process environment. Pass `--workspace ID` after a subcommand to select a different workspace.

```sh
/tmp/klac object create --title '小林' --key 'import-contact-1'
/tmp/klac object get --id OBJECT_ID
/tmp/klac object update --id OBJECT_ID --title '林同學' --version 1 --key 'rename-contact-1'
```

The create response includes the object ID. Use the version from the latest read when updating. A retry of a write must use the original payload and key. A new write gets a new key.

Successful object operations return JSON on stdout and exit with status 0. API and transport failures return status 1. Argument and configuration errors return status 2. Errors are JSON on stderr with `error.code` and `error.message`.
