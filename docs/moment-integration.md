# Moment ↔ Bargain Arena (formerly Auction Arena): the Arena side

Moment provides identity, keeps an external contract index and sends fixed synthetic ticket events. The Arena runs the
negotiation, keeps the contract text, collects both confirmations and executes on Hedera. This file describes what the
Arena implements and the exact wire format it expects from Moment. Moment's endpoints are not live yet; everything here
runs against the local mock (`scripts/mock-moment.js`) and is covered by `test/moment.test.js`.

## 1. Login with Moment (OIDC)

| Arena route | What it does |
|---|---|
| `GET /auth/moment/start` | New `state`, `nonce` and PKCE verifier kept on the server; a 10-minute `arena_oidc` cookie (Path `/auth/moment`) binds the state to this browser; 302 to Moment's `authorization_endpoint` with `response_type=code`, `scope=openid`, `code_challenge_method=S256` and `resource`. Optional `?back=/contracts/<id>?version=N`. |
| `GET /auth/moment/callback` | Checks the state against the browser's cookie (single use), exchanges the code at the `token_endpoint` (with `code_verifier`, `redirect_uri`, `resource`; client auth `client_secret_basic` by default), verifies the ID token and signs the user in. |
| `POST /api/logout` | Deletes the session on the server and clears the cookie. |

ID token checks: JWS signature against the issuer's `jwks_uri` (RS/PS/ES/EdDSA only; never `none` or HS*; JWKS refetched once on an unknown key for rotation), `iss` equal to `MOMENT_ISSUER`, `aud` contains the client id (and `azp` when there are several audiences), `exp` (60 s skew), `iat` not in the future, `nonce` equal to ours, a non-empty `sub`.

Accounts are bound to `(iss, sub)`. The first Moment login creates an account with no champ; the user picks a display name and a champ on the next screen (`POST /api/profile`). Only `openid` is requested; no email, name or picture.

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

Each party confirms the same version and hash under their own login (`POST /api/confirm { game, version, terms_sha256 }`); a stale version or hash is refused. Each confirmation stores the user, their Moment `(iss, sub)`, the time, a credential id (a hash prefix of the session that confirmed) and the consent wording version `arena-confirm-v1`. The confirm screen says that the index syncs to both parties' Moment accounts.

`GET /contracts/<id>?version=N` is the permanent link (the page); its data comes from `GET /api/contracts/<id>?version=N`, which answers only the two parties (404 for anyone else, 401 when logged out).

The HCS terms publication at settlement is unchanged.

## 3. Index sync to Moment (Arena → Moment)

When both parties confirmed **and both logged in with Moment**, the contract goes on a persistent queue (`data/contracts.json`). Otherwise its sync status is `not_linked` (Arena only).

`POST {MOMENT_API_URL}/api/v1/integrations/auction-arena/contracts`, signed (section 5), body:

```json
{ "external_contract_id": "<uuid>", "external_version": 1, "contract_kind": "performance", "title": "Friday night set",
  "terms_sha256": "<64 hex>", "arena_url": "https://freethestage.credex.party/contracts/<uuid>?version=1", "activity_id": null,
  "parties": [{ "role": "seller", "moment_user_id": "<sub>" }, { "role": "buyer", "moment_user_id": "<sub>" }],
  "confirmations": [{ "moment_user_id": "<sub>", "role": "seller", "confirmed_at": "<ISO>", "credential_id": "<16 hex>", "consent_version": "arena-confirm-v1" }, …],
  "confirmed_at": "<ISO, the later confirmation>", "confirmation_source": "arena_attested" }
```

Expected answers: `201 {"id": "<Moment link UUID>"}` new, `200 {"id"}` same request again; `409` same version with other content. Arena stores `id` as the Moment index id. Retries: 5 s, 15 s, 1 min, 5 min, 15 min, then hourly for `0`/5xx/408/429; a 409 (`conflict`) or other 4xx (`rejected`) stops and shows a RETRY button. A retry sends the same body with a new nonce.

## 4. Demo ticket events (Moment → Arena)

1. A party opens a confirmed, synced contract and taps **RUN MOMENT DEMO SALES**: `POST /api/contracts/<id>/demo` creates a demo run that freezes the version, hash, Moment index id and on-chain deal id.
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

HMAC-SHA256, separate keys per direction and environment. String to sign (fields joined by `\n`):

```
<version>\n<METHOD>\n<path and query>\n<unix seconds>\n<nonce>\n<lowercase hex sha256 of the raw body>
```

| Direction | Version | Headers |
|---|---|---|
| Arena → Moment | `arena-hmac-v1` | `X-Arena-Key-Id`, `X-Arena-Timestamp`, `X-Arena-Nonce`, `X-Arena-Signature` |
| Moment → Arena | `moment-hmac-v1` | `X-Moment-Key-Id`, `X-Moment-Timestamp`, `X-Moment-Nonce`, `X-Moment-Signature` |

Signature = base64url (no padding) of the HMAC. Nonce: 16–128 chars of `[A-Za-z0-9_-]`. Window ±300 s, nonces remembered for the window, constant-time compare. Keys are `keyId:secret` lists, comma-separated during a rotation (the first one signs; all verify).

## 6. What Arena needs from Moment (per environment)

| Arena setting | From Moment |
|---|---|
| `MOMENT_ISSUER` | the exact `issuer` of `/api/v1/oauth2/mcp/.well-known/openid-configuration` |
| `MOMENT_CLIENT_ID` (and `MOMENT_CLIENT_SECRET` only if Moment issues confidential clients) | Arena's registered client (redirect URI `https://freethestage.credex.party/auth/moment/callback`, scope `openid`, PKCE S256) |
| `MOMENT_TOKEN_AUTH` | `none` for a public client (what Moment offers today); `client_secret_basic` or `client_secret_post` for a confidential one |
| `MOMENT_RESOURCE` | the MCP resource value this environment requires on authorize and token |
| `MOMENT_API_URL` | Moment backend base URL for the two machine calls |
| `ARENA_TO_MOMENT_KEYS` | the key id + secret Moment will accept from Arena |
| `MOMENT_TO_ARENA_KEYS` | the key id + secret Moment signs its pushes with |
| (Moment needs from Arena) | callback URL, Arena origin and contract link prefix `https://freethestage.credex.party/contracts/`, push URL `https://freethestage.credex.party/api/integrations/moment/demo-ticket-events` |

Also confirm with Moment: the field names in sections 3 and 4 (they follow the plan, Moment has not built them yet), and whether the dispatch call is made by Arena (as here) or from Moment's side.

### What Moment's dev environment offers today (checked Dec 5, 2026)

- Issuer `https://moment-backend-dev-development.up.railway.app/api/v1/oauth2/mcp` (also served at `moment-dev.credex.party`): discovery, JWKS (one Ed25519 key, `EdDSA` ID tokens), `iss` on the authorization response (Arena checks it), token auth `none` only: a **public client** with PKCE and no secret (`MOMENT_TOKEN_AUTH=none`), and an open dynamic registration endpoint (`scripts/register-moment-client.js`).
- Dev MCP resource (its protected-resource metadata points at the dev issuer): `https://moment-mcp-isolated-development-5c9c.up.railway.app/mcp`.
- Not there yet (404): the contract index, the dispatch call and the `me/external-contracts` list. Until they are, only login can be tested against the real Moment; the rest runs against the mock.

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
