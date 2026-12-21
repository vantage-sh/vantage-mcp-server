# OAuth full login (staging)

A user adds the staging server to an MCP client, approves the consent screen, signs in with Auth0, and the client receives a token it uses for tool calls and reuses on reconnect. This is the only place the Auth0 leg (`/callback`, `/token`, refresh) can be verified, because local Auth0 settings are placeholders.

## Sub-features

- `staging-deploy`: the commit under test is what `hosted-mcp-staging.vantage.sh` serves.
- `staging-authorize`: Inspector completes discovery, registration, consent, and Auth0 login, and lands back connected.
- `staging-identity` requires a verified email or an enterprise identity with only a uniquely linked subject. Confirm read-only consent. Use synthetic identities in the automated tests for refusals.
- `staging-sso`: **Allow SSO** looks up the user's identity provider in Core and redirects to the configured Auth0 domain with the selected connection.
- `staging-tool-call`: an authorized call such as `list-workspaces` succeeds as the signed-in user.
- `staging-no-account`: an Auth0 login that Core refuses (no Vantage user, no account, or no hosted MCP token) returns the client an `access_denied` error from `/callback` instead of connecting. `/callback` logs `OAuth login rejected by Vantage API` with `oauth_core_access:denied`.
- `staging-reconnect`: disconnecting and reconnecting reuses a token issued under the current policy. A token issued before the policy change requires a new sign-in.
- `staging-refresh`: verify a `grant_type=refresh_token` request for both a verified email account and a linked enterprise SSO account with only a subject. Confirm token rotation and a Core-backed read using each refreshed connection. A successful refresh alone does not verify that Core accepts the new access token.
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
- **Open Inspector.** Run `npm run inspector` and open the local URL it prints. Connect over Streamable HTTP to `https://hosted-mcp-staging.vantage.sh/mcp`. Inspector starts OAuth after the 401.
- **Approve and sign in (user).** The consent page on `hosted-mcp-staging.vantage.sh` names the client and shows **Allow Access**. The user approves, signs in at Auth0, and is returned to Inspector, now connected. For a step-by-step view, use **Open Auth Settings** and then **Guided OAuth Flow**; **OAuth Flow Progress** shows each stage.
- **SSO login (user).** With fresh OAuth state and a staging SSO account, the user enters their email and chooses **Allow SSO**. Confirm `POST /authorize/consent` returns 302 to the configured Auth0 domain with the expected connection, then verify sign-in returns to Inspector. Keep the email and redirect query string out of evidence.
- **No-account login (optional).** Repeat the authorization with a fresh OAuth state and an Auth0 identity that has no staging Vantage user. The user lands back in Inspector with `access_denied` and an error description that links `https://console-staging.vantage.sh`, does not name their email, and does not offer agent signup. Inspector is not connected.
- **Call a tool.** Choose **Tools**, **List Tools**, select `list-workspaces`, and choose **Run Tool**. The result is the signed-in user's workspaces and is not an error.
- **Reconnect.** Choose **Disconnect**, then **Connect**. Inspector connects without opening the consent page, and `list-workspaces` still succeeds.
- **Fresh authorization.** Choose **Clear OAuth State** in the auth settings, then **Connect**. A new registration and the consent page appear again.
- **Refresh.** Run once with a verified email login and once with a linked enterprise SSO login that returns only a subject. Confirm each login type independently. The helper records the supplied label. Export the approved client's `client` and `tokens` objects, including a current access token and refresh token, to a permissions-600 JSON file in the staging manifest's `state/`. Run `npx tsx "$S/oauth-refresh.ts" "$RUN_DIR" --credentials-file "$RUN_DIR/state/oauth.json" --resource-path /mcp --login-kind verified-email`. Use `--login-kind subject-only-sso` with the second login's credentials.
- **Compare access.** The helper calls `get-myself` before refresh, makes one refresh grant at `/token`, saves the rotated credentials privately and calls `get-myself` again. Confirm the same default workspace, workspace token set and owner role. These fields can match for different users. Check Core audit records for both calls to confirm the same user and account, then record only the outcome in the verification report. Leave identity verification pending if that evidence is unavailable. Use the rotated file for any later refresh and remove credentials at cleanup. A fresh login cannot verify refresh.
- **Proof.** The user shares screenshots, or the agent reads Inspector's **History** panel. Then query Datadog read-only for `env:staging service:vantage-mcp-server` over the test window. Expect `GET /authorize` 200, `POST /authorize/consent` 302, `GET /callback` 302, `POST /token` 200, and a `tool/list-workspaces` span with no error. A callback can also redirect on failure. Verify that `GET /v2/me` returns 2xx under `/callback` at sign-in and under `/token` on refresh.
- **Restore staging.** Run `gh workflow run "Deploy Worker Staging" --ref main` with no `ref` input, and watch it to `success`. Do this even if the journey failed.

## Canonical resource metadata and CIMD

Hosted HTTPS deployments enable CIMD with `global_fetch_strictly_public`. Test the deployed revision directly.

- Check a read with an existing client before and after the approved deploy. For a pre-policy grant expect HTTP 401 after rollout, then reconnect with a fresh authorization and confirm the read succeeds. Test refresh only with the new grant.
- Check that protected resource discovery advertises `https://hosted-mcp-staging.vantage.sh/mcp` and that the authorization server advertises `client_id_metadata_document_supported: true`.
- Use a fresh client with an HTTPS client ID and check that consent shows the expected client ID domain. Repeat with a dynamically registered client and check that no client ID domain is shown. Complete sign-in and a read-only tool call for each, then check refresh using the procedure above.
- Keep the HTTPS metadata document available until the refresh check finishes.

## Gotchas

- Any merge to `main` triggers a staging deploy and silently replaces the commit under test. Re-run the confirm step before trusting a result, and redeploy if a `push` run landed.
- The branch's `wrangler.jsonc` is what deploys, including staging-only compatibility flags and vars. A branch that changes them changes staging for everyone until it is restored.
- Check the hosted Auth0 application’s rotation and overlap settings with read-only access before rollout. MCP token rotation does not establish upstream rotation.
- Do not induce terminal refresh failures (`invalid_grant`) on shared staging. The provider-level tests cover them.
- Inspector can reuse saved OAuth credentials. Use a disposable connection for the fresh login and confirm an actual refresh grant at `/token` before recording a refresh as successful.
- Production data investigations are out of scope here. Staging evidence comes from Inspector and read-only Datadog only.
