# iPad WKWebView verification

Run `bash e2e/ipad/run.sh` on an Apple Silicon Mac with Xcode, the iOS 26.2 Simulator runtime and an iPad (A16) device profile, Homebrew, Go, Bun, and `jq`. Install the workspace dependencies with `bun install --frozen-lockfile` first. The script uses local ports 4173, 8080, and 55432.

To run it in GitHub Actions, install [workflow.yml](workflow.yml) as `.github/workflows/ipad-webview.yml` in the private repository with a credential authorized to write workflows. Dispatch **iPad WebView verification** from Actions. The job builds the web app, Go API and CLI, starts a disposable PostgreSQL instance, and compiles a test-only UIKit app on the runner. The test uses separate synthetic user and agent credentials. The runner deletes its simulator and fixture and publishes no artifacts.

The check uses `UITextInput` marked text in an iPad WKWebView. It asserts that a CLI insertion arrives during Chinese composition without moving the caret, that WebKit commits the composition on the original block, and that undo keeps the agent's summary. Testing the Chinese software keyboard or an external keyboard still requires its own input session.

For browser-only coverage, install Playwright WebKit and run `bun e2e/ipad/tablet.ts` with the environment variables in [the browser test guide](../README.md). This runs WebKit with an iPad device profile and verifies a live CLI insertion, caret stability and local undo. The device profile emulates the tablet viewport and input capabilities. Native marked-text input is covered by the simulator harness above.
