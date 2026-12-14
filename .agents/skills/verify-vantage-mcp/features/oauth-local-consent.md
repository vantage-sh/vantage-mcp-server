# OAuth discovery, registration, and consent (local)

Before an MCP client can call a tool, it gets a 401 challenge, discovers the protected-resource and authorization-server metadata, registers itself, and sends the user to a consent screen. That screen names the client and warns when the client is a local app or unverified.

## Sub-features

- `oauth-challenge`: an unauthenticated `POST /mcp` returns 401 with a `Bearer` `WWW-Authenticate` header that points to `resource_metadata`.
- `oauth-discovery`: `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server` advertise the authorize, token, and registration endpoints, with PKCE `S256`.
- `oauth-dcr`: `POST /register` returns 201 with a `client_id` for valid metadata, and 400 `invalid_client_metadata` for invalid redirect URIs (fragments, credentials, plain http off loopback).
- `consent-local-app`: a loopback redirect (Inspector, Claude Code) shows the **Local application** note naming the host. A well-known name on loopback (Claude Code, Cursor, VS Code) also shows that note, because loopback does not identify the application.
- `consent-permissions`: the screen lists read and change access to the user's Vantage data. It does not list Auth0 identity scopes.
- `consent-unverified`: a non-loopback redirect from an unrecognised client shows **Unverified application** and the redirect host. A well-known name (for example `Claude`) on a foreign host adds "uses the name of a well-known client". The warning is omitted only when the name matches a known client and the redirect used for this request is on that client's host.
- `consent-recognised-chatgpt`: `ChatGPT` with either `https://chatgpt.com/connector_platform_oauth_redirect` or `https://chatgpt.com/connector/oauth/<callback_id>` shows no application warning. Recognition uses the selected, provider-validated redirect, even if the client registered additional unknown redirects. A registered foreign or lookalike host still shows both warnings. Registration rejects plain HTTP on `chatgpt.com`.
- `consent-no-framing`: the consent response sends `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`, so another site cannot embed the page and trick a signed-in user into clicking **Allow Access**. The transaction cookie is `SameSite=None` on hosted environments, so it would otherwise be sent inside a frame.
- `consent-csrf`: the consent form carries `transaction_state` and `consent_token`, and the response sets an `auth0_req_<state>` cookie.
- `authorize-unknown-client`: an unregistered `client_id` gets a 4xx and no consent form.

## How to get to it (user POV)

- Add `http://127.0.0.1:<port>/mcp` as a remote server in any OAuth-capable MCP client (Inspector, Claude Code, Cursor). The client runs discovery and registration and opens the consent screen in a browser.
- In the Inspector UI, choose **Open Auth Settings** and then **Guided OAuth Flow** to step through the same stages one at a time.

## Driving it with oauth-consent.ts

Preconditions:

- An oauth-mode run: `scripts/verify.sh launch oauth`, and `scripts/verify.sh doctor "$RUN_DIR"` all `PASS`.

- **Walk the client flow.** Run `npx tsx .agents/skills/verify-vantage-mcp/scripts/oauth-consent.ts "$RUN_DIR"`. Each check prints `PASS` or `FAIL`, ending with `N/N checks passed`. The exit code is 0 only when all pass.
- **Challenge and discovery.** Checks `challenge-401`, `challenge-www-authenticate`, `protected-resource-metadata`, `authorization-server-metadata`, `pkce-s256-advertised`. `exchanges.jsonl` shows the `resource_metadata` URL taken from the challenge and fetched next.
- **Registration.** Checks `register-local-client` (`MCP Inspector (verify)` with `http://localhost:6274/oauth/callback`), `register-unverified-client` (`Claude` with `https://verify.example/callback`), and `register-rejects-invalid-redirect`. `worker.log` shows matching `OAuth client registration` lines with `oauth_registration_outcome` `accepted` and `rejected`.
- **Consent screen.** `consent-mcp-resource.html` and `consent-unverified-client.html` are the rendered pages. Checks `consent-renders`, `consent-names-client`, `consent-local-application-note`, `consent-forbids-framing`, `consent-unverified-warning`, `consent-well-known-name-warning`, `consent-form-carries-csrf-fields`, `consent-sets-transaction-cookie`. `worker.log` shows `OAuth consent shown` with `oauth_client_recognised` and `oauth_redirect_hosts`.
- **Negative path.** Check `authorize-rejects-unknown-client` expects a 4xx with no **Allow Access** button.
- **Proof.** Each invocation creates a fresh `evidence/oauth-consent-*/` directory. Its `summary.json` shows `failed: 0` and the tested commit; `run.env` records the branch. Preserve every attempt.

## Gotchas

- Do not click or submit **Allow Access** locally. `POST /authorize/consent` returns 500, because the Worker runs OIDC discovery against `AUTH0_DOMAIN=local-dummy`. That is the expected boundary, not a regression. Continue on staging.
- Launching in token mode turns this feature off. OAuth endpoints are not served, and `oauth-consent.ts` refuses to run.
- A recognised name suppresses the warnings only together with that client's own host. Loopback always shows the **Local application** note, including for Claude Code. `MCP Inspector (verify)` is deliberately unrecognised, so it shows the same note. `https://verify.example/callback` stays a valid unverified registration.
- For `consent-recognised-chatgpt`, register `ChatGPT` with both a ChatGPT callback above and `https://verify.example/callback`. Open authorization once for each redirect. The ChatGPT destination should have no application warning; `verify.example` should show both warnings. The OAuth provider must still reject a redirect absent from the registration. Run this case manually because `oauth-consent.ts` does not exercise it.

## Canonical resource metadata

Run the consent walk once with the default settings and again with a fresh Worker started by `VERIFY_WORKER_VARS="MCP_OAUTH_METADATA_ENABLED:true" "$S/verify.sh" launch oauth 8790`. Run doctor for each launch.

- In the enabled run, inspect the protected resource discovery response in `exchanges.jsonl`. Expect the run's `/mcp` URL, its origin as the only authorization server, the header bearer method and the name `Vantage Hosted MCP Server`.
- Repeat a registered client's authorization request with the resource path changed to `/sse`. With the flag enabled, expect `invalid_target` at the registered callback and no consent form. Inspect the redirect without following it. The retired transport stays unavailable in both modes.
- Local HTTP runs keep Client ID Metadata Documents (CIMD) disabled. Dynamic registration through `/register` should still reach consent without a client ID domain. Use the [staging flow](oauth-staging-full-flow.md) to verify HTTPS client IDs.
