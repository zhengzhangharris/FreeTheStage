# Moment ↔ Bargain Arena (formerly Auction Arena): the Arena side

Moment provides identity, keeps a record of external agreements (its production external agreements API) and, later, sends fixed synthetic ticket events. The Arena runs the
negotiation, keeps the contract text, collects both confirmations and executes on Hedera. This file describes what the
Arena implements and the exact wire format it expects from Moment. Login and the agreements API are live on Moment production; the demo ticket dispatch is not yet. Everything also runs
against the local mock (`scripts/mock-moment.js`) and is covered by `test/moment.test.js`.

## 1. Login with Moment (OIDC)

| Arena route | What it does |
|---|---|
| `GET /auth/moment/start` | New `state`, `nonce` and PKCE verifier kept on the server; a 10-minute `arena_oidc` cookie (Path `/auth/moment`) binds the state to this browser; 302 to Moment's `authorization_endpoint` with `response_type=code`, `scope` from `MOMENT_SCOPE` (default `openid`; `openid moment.agreements.sync` once Moment has registered the client as an agreements integration), `code_challenge_method=S256` and `resource`. Optional `?back=/contracts/<id>?version=N`. |
| `GET /auth/moment/callback` | Checks the state against the browser's cookie (single use), exchanges the code at the `token_endpoint` (with `code_verifier`, `redirect_uri`, `resource`; client auth `client_secret_basic` by default), verifies the ID token and signs the user in. |
| `POST /api/logout` | Deletes the session on the server and clears the cookie. |

ID token checks: JWS signature against the issuer's `jwks_uri` (RS/PS/ES/EdDSA only; never `none` or HS*; JWKS refetched once on an unknown key for rotation), `iss` equal to `MOMENT_ISSUER`, `aud` contains the client id (and `azp` when there are several audiences), `exp` (60 s skew), `iat` not in the future, `nonce` equal to ours, a non-empty `sub`.

Accounts are bound to `(iss, sub)`. The first Moment login creates an account with no champ; the user picks a display name and a champ on the next screen (`POST /api/profile`). Only `openid` (plus `moment.agreements.sync`, the user's permission to sync their agreement records) is requested; no email, name or picture.

Sessions: a random token in a host-only cookie `arena` (`HttpOnly; SameSite=Lax; Path=/`, plus `Secure` when `ARENA_PUBLIC_URL` is https, no `Domain`), 30 days; the server keeps only its sha256. Client secret, verifier and tokens never reach the browser or a URL.

The nickname login (`POST /api/login`) stays as a dev fallback: on by default only while Moment login is not configured; `ARENA_DEV_LOGIN=1` keeps it on next to Moment, `ARENA_DEV_LOGIN=0` turns it off.

## 2. Durable contracts

A deal (an accept, before the confirm gavel) becomes a contract with a permanent UUID and version 1. A version is immutable; a revision would be a new version (none are made yet). The body is the agreed terms only (no sealed limits, bids, accounts or sessions):

```json
{ "schema": "arena.contract/v1", "contract_kind": "performance | venue | service", "title": "…",
  "item": { "name": "…", "desc": "…", "details": "…", "image": "<sha256 of the photo> | null" },
  "price": { "currency": "USD", "amount_minor": 21000 }, "clauses": [{ "label": "…", "value": "yes | no" }],
  "protocol": { "first_mover": "seller", "mode": "alternating", "rounds": 6, "objective": "fair" },
  "venue": "concert", "parties": [{ "role": "seller", "arena_user": "u3", "champ": "tie", "moment_user": "<sub> | null" }, { "role": "buyer", … }],
  "arena_game": "g4", "created_at": "2026-12-05T13:40:00.000Z" }
```

**`terms_sha256`** = lowercase hex SHA-256 (no `0x`) of the body as canonical JSON: UTF-8, object keys sorted recursively, no whitespace (`src/terms.js` `canonical`).

Each party confirms the same version and hash under their own login (`POST /api/confirm { game, version, terms_sha256 }`); a stale version or hash is refused. Each confirmation stores the user, their Moment `(iss, sub)`, the time, a credential id (a hash prefix of the session that confirmed) and the consent wording version `arena-confirm-v2`. The confirm screen says that a summary and the link go to Moment's agreements for each side logged in with Moment.

`GET /contracts/<id>?version=N` is the permanent link (the page); its data comes from `GET /api/contracts/<id>?version=N`, which answers only the two parties (404 for anyone else, 401 when logged out).

The HCS terms publication at settlement is unchanged.

## 3. Reporting the agreement to Moment (Arena → Moment)

Moment's external agreements API (all under `{MOMENT_API_URL}/api/v1`, signed as in section 5):

| Call | When Arena makes it |
|---|---|
| `POST /integrations/external-agreements` | first report of a confirmed contract |
| `POST /integrations/external-agreements/:external_id/versions` | a newer confirmed version (with `expected_revision`) |
| `GET /integrations/external-agreements/:external_id` | after `external_agreement_revision_conflict`, to read the current revision |
| `…/soft-delete`, `…/restore`, `…/supersede` | supported by the client (`op`), not used by Arena yet |

When both parties confirmed and **at least one** logged in with Moment, the contract goes on a persistent queue (`data/contracts.json`). With nobody on Moment its sync status is `not_linked` (Arena only). Body of a create:

```json
{ "request_id": "<uuid, the same on every automatic retry>", "external_id": "<contract uuid>", "external_version": "1",
  "contract_type": "performance | venue | service", "name": "Friday night set",
  "description": "The seller and the buyer agreed on \"Friday night set\" for $210.00 on Auction Arena. Clauses: … Both confirmed version 1 (terms SHA-256 …). The full terms are at the link.",
  "external_url": "https://freethestage.credex.party/contracts/<uuid>?version=1", "reported_agreed_at": "<ISO, the later confirmation>",
  "external_data": { "schema": "arena.agreement/v1", "terms_sha256": "<64 hex>", "arena_game": "g4", "price": { "currency": "USD", "amount_minor": 21000 },
    "clauses": [{ "label": "…", "value": "yes" }], "parties": [{ "role": "seller", "on_moment": true }, { "role": "buyer", "on_moment": false }],
    "confirmations": [{ "role": "seller", "confirmed_at": "<ISO>", "credential_id": "<16 hex>", "consent_version": "arena-confirm-v2" }, …],
    "confirmation_source": "arena_attested", "onchain_deal": null },
  "participants": [{ "issuer": "<MOMENT_ISSUER>", "subject": "<Moment user id>" }] }
```

Participants are only the parties who logged in with Moment; Moment never guesses the others. A versions call sends the same content without `external_id`, plus `expected_revision`.

Answers: `201` / `200` with a receipt (Arena keeps the agreement id, revision and version id); errors in Moment's envelope `{ code, message, retryable }`:

| Answer | Arena's sync status |
|---|---|
| 200 / 201 | `synced` |
| `retryable: true`, 5xx, 408, 429, network | `retrying` with the same `request_id`: 5 s, 15 s, 1 min, 5 min, 15 min, then hourly |
| 409 `external_agreement_revision_conflict` | reads the current revision (GET) and tries again |
| 403 `external_agreement_sync_not_authorized` | `needs_consent`: a party logs in with Moment again and allows syncing, then RETRY |
| other 409 (`version_conflict`, `request_conflict`) | `conflict` |
| other 4xx (input, `url_not_allowed` 422, signature 401) | `rejected` |

RETRY on the contract page re-queues it as a new command (a new `request_id`); Moment returns the existing record when the content is the same.

## 4. Demo ticket events (Moment → Arena)

Not in Moment yet (only the mock has it). The link id below is Moment's agreement id.

1. A party opens a confirmed, synced contract and taps **RUN MOMENT DEMO SALES**: `POST /api/contracts/<id>/demo` creates a demo run that freezes the version, hash, Moment agreement id and on-chain deal id.
2. Arena asks Moment to deliver: `POST {MOMENT_API_URL}/api/v1/integrations/auction-arena/demo-ticket-events/v1/dispatch` (signed) with `{ "demo_run_id", "external_contract_link_id" }`. No amount, no callback URL. Expected `202`.
3. Moment pushes to `POST https://<arena>/api/integrations/moment/demo-ticket-events` (signed by Moment):

```json
{ "delivery_id": "<uuid>", "demo_run_id": "<uuid>", "external_contract_link_id": "<Moment link uuid>", "external_version": 1, "terms_sha256": "<64 hex>",
  "event": { "schema": "moment.auction-arena-demo-ticket-event/v1", "mode": "synthetic_demo", "event_id": "demo-sale-001", "scenario_id": "auction-arena-demo-001",
    "occurred_at": "2026-12-05T10:00:00Z", "currency": "USD", "gross_minor": 10000, "corrects_event_id": null } }
```

Arena verifies the signature, checks the run and that link id, version and hash match what the run froze, stores the event, then answers `202 {"ok":true,"status":"received"}`. Dedupe key `(moment-auction-arena, MOMENT_ENV, demo_run_id, event_id)`: the same delivery again → `200 {"duplicate":true}`; same key with other content → `409`. The same fixed event in a new run of the same contract is kept but marked `replay` (not new revenue). Execution is async: `reportRevenue(dealId, gross_minor/100 dollars)` on the Mechanism contract, retried up to 6 times; without Hedera keys it is marked `simulated`.

The contract page shows four separate statuses: contract confirmed · index synced · event received · on-chain executed. A real testnet splitter / fund pool is **not** built (reportRevenue only emits an event).

## 5. Machine signatures

HMAC-SHA256, base64url without padding. Separate keys per direction and environment; keys are `keyId:secret` lists, comma-separated during a rotation (the first one signs; all verify). Window ±300 s, nonces 16–128 chars of `[A-Za-z0-9_-]`, a new nonce on every HTTP retry, constant-time compare.

**Arena → Moment** (Moment's `moment-integration-hmac-v1`): headers `X-Moment-Integration-Key-Id`, `-Timestamp`, `-Nonce`, `-Signature`; signed string, no trailing newline:

```
moment-integration-hmac-v1
<METHOD>
<path and query>
<key id>
<unix seconds>
<nonce>
<lowercase hex sha256 of the raw body>
```

**Moment → Arena** (demo ticket pushes, `moment-hmac-v1`): headers `X-Moment-Key-Id`, `-Timestamp`, `-Nonce`, `-Signature` over `<version>\n<METHOD>\n<path and query>\n<unix seconds>\n<nonce>\n<body sha256>`.

## 6. What Moment registers for Arena (per environment)

Moment lists Arena in its `EXTERNAL_AGREEMENT_INTEGRATIONS_JSON` (server-side secret; a self-registered public client cannot get the sync scope):

```json
[{ "client_id": "<Arena's OAuth client id>", "name": "Free The Stage", "allowed_url_origins": ["https://freethestage.credex.party"],
   "keys": [{ "id": "fts-production-v1", "secret": "<the same secret as Arena's ARENA_TO_MOMENT_KEYS, at least 32 bytes>" }] }]
```

The secret is generated on Arena's side, stored in Railway as `ARENA_TO_MOMENT_KEYS=fts-production-v1:<secret>`, and handed to Moment privately, never in chat or the repo.

| Arena setting | Value |
|---|---|
| `MOMENT_ISSUER` | the exact `issuer` of `/api/v1/oauth2/mcp/.well-known/openid-configuration` |
| `MOMENT_CLIENT_ID` | the registered client (redirect URI `https://freethestage.credex.party/auth/moment/callback`) |
| `MOMENT_TOKEN_AUTH` | `none` (public client with PKCE) |
| `MOMENT_RESOURCE` | the MCP resource this environment requires |
| `MOMENT_SCOPE` | `openid` until Moment has registered the client, then `openid moment.agreements.sync` (asking for it earlier fails the login) |
| `MOMENT_API_URL` | Moment backend base URL |
| `ARENA_TO_MOMENT_KEYS` | `keyId:secret` Moment lists for this client |
| `MOMENT_TO_ARENA_KEYS` | the key Moment signs demo ticket pushes with (later) |

### What Moment's dev environment offers today (checked Dec 5, 2026)

- Issuer `https://moment-backend-dev-development.up.railway.app/api/v1/oauth2/mcp` (also served at `moment-dev.credex.party`): discovery, JWKS (one Ed25519 key, `EdDSA` ID tokens), `iss` on the authorization response (Arena checks it), token auth `none` only: a **public client** with PKCE and no secret (`MOMENT_TOKEN_AUTH=none`), and an open dynamic registration endpoint (`scripts/register-moment-client.js`).
- Dev MCP resource (its protected-resource metadata points at the dev issuer): `https://moment-mcp-isolated-development-5c9c.up.railway.app/mcp`.
- Not there: the demo ticket dispatch. The external agreements API is on production (section 3).

### Moment production (checked Dec 6, 2026)

- Issuer `https://backend-production-727b.up.railway.app/api/v1/oauth2/mcp` (also served by `moment-app.metana.ai`); same shape as dev: public client, PKCE, EdDSA, `iss` parameter, open dynamic registration. Consent happens on `moment-app.metana.ai`.
- MCP resource: `https://moment-app-mcp.credex.party/mcp`.
- The deployed Arena (`https://freethestage.credex.party`) uses a production client registered with `scripts/register-moment-client.js`. The contract index and dispatch calls are not on production yet either.

## 7. Deploying to https://freethestage.credex.party

- Run `npm start` (Node 22+) on a host with HTTPS and a persistent volume. With the volume mounted at `/data`, set `ARENA_DATA=/data/arena` (users, sessions, records, contracts, events) and `ARENA_UPLOADS=/data/uploads` (loot photos).
- Set `ARENA_PUBLIC_URL=https://freethestage.credex.party` (it turns on the `Secure` cookie flag and builds the callback and contract links), `MOMENT_ENV=prod` or `dev`, and the secrets from `.env.example` as host environment variables, never in the repo.
- Cloudflare: a CNAME `freethestage` to the host's target, SSL mode Full (strict); no caching for `/auth/*`, `/api/*`, `/contracts/*`; no interactive challenge on `/api/integrations/moment/*`.
- Arena's cookie is host-only, so it is never shared with Moment's.

## Try it locally

```bash
ARENA_PUBLIC_URL=http://localhost:8000 node scripts/mock-moment.js
```

Copy the printed lines into `.env`, start `node server.js`, then log in twice (two browser profiles) as different mock users, make a deal, confirm on both sides and open MY CONTRACTS → OPEN THE CONTRACT.
