# CLI and browser acceptance test

This Bun script drives Chromium through Playwright. It creates a real Object through the agent CLI, retries the create, follows the Object link in Web, edits its title as a user, reads and updates it through the CLI, and checks the refreshed UI. An assertion or process failure exits nonzero. Each run leaves one Object in the chosen test workspace.

From the repository root, install the workspace dependencies with `bun install`, then install the browser with `cd e2e && bunx playwright install chromium`. Start PostgreSQL, the API and Web. Provision distinct writer credentials for one user and one agent in the same test workspace. Configure Web to proxy to the same API as the CLI.

Set the two credentials through `KLAC_USER_TOKEN` and `KLAC_AGENT_TOKEN` in the environment. From the repository root, run:

```sh
(cd cli && go build -o /tmp/klac-e2e .)
KLAC_CLI=/tmp/klac-e2e KLAC_API_URL=http://127.0.0.1:8080 \
  KLAC_WEB_URL=http://127.0.0.1:5173 KLAC_WORKSPACE=example \
  bun run --cwd e2e test
```
