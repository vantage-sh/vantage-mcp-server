# OAuth full login (staging)

A user adds the staging server to an MCP client, approves the consent screen, signs in with Auth0, and the client receives a token it uses for tool calls and reuses on reconnect. This is the only place the Auth0 leg (`/callback`, `/token`, refresh) can be verified, because local Auth0 settings are placeholders.

## Sub-features

- `staging-deploy`: the commit under test is what `hosted-mcp-staging.vantage.sh` serves.
- `staging-authorize`: Inspector completes discovery, registration, consent, and Auth0 login, and lands back connected.
- `staging-tool-call`: an authorized call such as `list-workspaces` succeeds as the signed-in user.
- `staging-no-account`: an Auth0 login that Core refuses (no Vantage user, no account, or no hosted MCP token) returns the client an `access_denied` error from `/callback` instead of connecting. `/callback` logs `OAuth login rejected by Vantage API` with `oauth_core_access:denied`.
- `staging-reconnect`: disconnecting and reconnecting reuses the issued token without a new consent screen.
- `staging-refresh`: a normal `grant_type=refresh_token` request succeeds, rotates the refresh token, and the resulting access token can call a Core-backed tool.
- `staging-fresh-auth`: **Clear OAuth State** forces a brand-new registration and login.
- `staging-restore`: staging is redeployed from `main` afterwards.

## How to get to it (user POV)

- In MCP Inspector, set **Transport Type** to **Streamable HTTP**, enter `https://hosted-mcp-staging.vantage.sh/mcp`, and choose **Connect**.
- Codex desktop, Cursor, or Claude configured against the same staging URL.

## Driving it with Inspector UI and gh

Preconditions:

- The user approved this staging deploy in the current conversation. Staging is shared, and this replaces whatever is deployed.
- The commit is pushed. Get its SHA with `git rev-parse HEAD`.
- The user will enter the Auth0 credentials themselves. The agent never types credentials.

- **Deploy the commit.** Run `gh workflow run "Deploy Worker Staging" --ref main -f ref=<sha>`, then `gh run list --workflow "Deploy Worker Staging" --limit 1 --json databaseId,status,createdAt` and `gh run watch <id> --exit-status`. The run concludes `success`.
- **Confirm what is live.** Run `gh run list --workflow "Deploy Worker Staging" --limit 5 --json databaseId,event,headSha,createdAt,conclusion`. Your dispatch must be the newest successful run; a later `push` run means `main` redeployed over it. `gh run view <id> --log | rg "HEAD is now at"` shows the checked-out SHA. `curl -s -o /dev/null -w '%{http_code}' https://hosted-mcp-staging.vantage.sh/.well-known/oauth-authorization-server` returns `200`.
- **Open Inspector.** Run `npm run inspector`. It opens `http://localhost:6274/?MCP_PROXY_AUTH_TOKEN=...` in the user's browser. Set **Transport Type** to **Streamable HTTP**, the URL to `https://hosted-mcp-staging.vantage.sh/mcp`, and choose **Connect**. Inspector starts OAuth after the 401.
- **Approve and sign in (user).** The consent page on `hosted-mcp-staging.vantage.sh` names the client and shows **Allow Access**. The user approves, signs in at Auth0, and is returned to Inspector, now connected. For a step-by-step view, use **Open Auth Settings** and then **Guided OAuth Flow**; **OAuth Flow Progress** shows each stage.
- **No-account login (optional).** Repeat the authorization with a fresh OAuth state and an Auth0 identity that has no staging Vantage user. The user lands back in Inspector with `access_denied` and an error description that links `https://console-staging.vantage.sh`, does not name their email, and does not offer agent signup. Inspector is not connected.
- **Call a tool.** Choose **Tools**, **List Tools**, select `list-workspaces`, and choose **Run Tool**. The result is the signed-in user's workspaces and is not an error.
- **Reconnect.** Choose **Disconnect**, then **Connect**. Inspector connects without opening the consent page, and `list-workspaces` still succeeds.
- **Fresh authorization.** Choose **Clear OAuth State** in the auth settings, then **Connect**. A new registration and the consent page appear again.
- **Refresh.** Export the approved client's `client` and `tokens` objects to a permissions-600 JSON file in the staging manifest's `state/`. Run `npx tsx "$S/oauth-refresh.ts" "$RUN_DIR" --credentials-file "$RUN_DIR/state/oauth.json" --resource-path /mcp`. The helper makes one real refresh-token grant through `/token`, saves rotated credentials privately before subsequent assertions, and verifies Core-backed reads with the refreshed access token. Use the saved rotated file for any later refresh. Keep reports; remove all credential files during cleanup. Do not count a new authorization-code login as refresh.
- **Proof.** The user shares screenshots, or the agent reads Inspector's **History** panel. Then query Datadog read-only for `env:staging service:vantage-mcp-server` over the test window. Expect `GET /authorize` 200, `POST /authorize/consent` 302, `GET /callback` 302, `POST /token` 200, and a `tool/list-workspaces` span with no error.
- **Restore staging.** Run `gh workflow run "Deploy Worker Staging" --ref main` with no `ref` input, and watch it to `success`. Do this even if the journey failed.

## Canonical resource metadata and CIMD

The default staging deploy leaves `MCP_OAUTH_METADATA_ENABLED` unset. To exercise the feature, use an approved staging revision with the variable set to `"true"` and the `global_fetch_strictly_public` compatibility flag. Keep production unchanged.

- Before deploying, confirm a read-only tool call succeeds with an existing client on the staging `/mcp` URL. Retry with the same connection after deploying, before clearing any OAuth state.
- Check that protected resource discovery advertises `https://hosted-mcp-staging.vantage.sh/mcp` and that the authorization server advertises `client_id_metadata_document_supported: true`.
- Use a fresh client with an HTTPS client ID and check that consent shows the expected client ID domain. Repeat with a dynamically registered client and check that no client ID domain is shown. Complete sign-in and a read-only tool call for each, then check refresh using the procedure above.
- Restore staging to `main`. Clients created with an HTTPS client ID will need CIMD enabled to refresh, so use a disposable client for this check.

## Gotchas

- Any merge to `main` triggers a staging deploy and silently replaces the commit under test. Re-run the confirm step before trusting a result, and redeploy if a `push` run landed.
- The branch's `wrangler.jsonc` is what deploys, including staging-only compatibility flags and vars. A branch that changes them changes staging for everyone until it is restored.
- Do not induce terminal refresh failures (`invalid_grant`) on shared staging. The provider-level tests cover them.
- Inspector reuses OAuth state per server URL in browser storage. If reconnect unexpectedly shows consent again, check whether state was cleared, before concluding refresh is broken.
- Inspector 0.21.2's **Quick Refresh** and **Guided Token Refresh** buttons restart its authorization-code state machine. They do not exercise a refresh-token grant. Use a client that actually refreshes or the SDK against `/token` for `staging-refresh`.
- Inspector 0.21.2's proxy can throw `Response constructor: Invalid response status code 204` when the server successfully terminates an HTTP session. If **Disconnect** leaves the UI marked connected, retain the proxy log, reload Inspector, and reconnect with its cached token. Report that workaround rather than claiming the literal Disconnect/Connect UI sequence passed.
- Production data investigations are out of scope here. Staging evidence comes from Inspector and read-only Datadog only.
