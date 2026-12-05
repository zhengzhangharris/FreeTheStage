// Arena's side of the Moment integration, read from the environment (all server-side, never sent to a browser):
//   MOMENT_ISSUER, MOMENT_CLIENT_ID, MOMENT_CLIENT_SECRET, MOMENT_RESOURCE, MOMENT_TOKEN_AUTH  login (src/oidc.js)
//   MOMENT_API_URL                     Moment's backend base URL, for the machine calls below
//   ARENA_TO_MOMENT_KEYS               "keyId:secret" (comma-separated during a rotation; the first signs) Arena → Moment
//   MOMENT_TO_ARENA_KEYS               "keyId:secret,…" that Moment signs its pushes to Arena with
//   MOMENT_ENV                         environment name in the event dedupe key (dev / prod)
//   ARENA_PUBLIC_URL                   this server's public origin, e.g. https://auction-arena.credex.party
//   ARENA_DEV_LOGIN                    1: keep the nickname login (default: on only while Moment login is not configured)
const { signer, verifier, parseKeys } = require('./hmac.js');
const { momentLogin } = require('./oidc.js');

const CONTRACTS_PATH = '/api/v1/integrations/auction-arena/contracts';
const DISPATCH_PATH = '/api/v1/integrations/auction-arena/demo-ticket-events/v1/dispatch';
const EVENTS_PATH = '/api/integrations/moment/demo-ticket-events';

function momentConfig(env = process.env, { fetch: f = fetch } = {}) {
  const publicUrl = env.ARENA_PUBLIC_URL || `http://localhost:${+env.PORT || 8000}`;
  const login = momentLogin({ issuer: env.MOMENT_ISSUER, clientId: env.MOMENT_CLIENT_ID, clientSecret: env.MOMENT_CLIENT_SECRET, resource: env.MOMENT_RESOURCE,
    tokenAuth: env.MOMENT_TOKEN_AUTH || 'client_secret_basic', publicUrl, fetch: f });
  const devLogin = env.ARENA_DEV_LOGIN != null && env.ARENA_DEV_LOGIN !== '' ? env.ARENA_DEV_LOGIN === '1' : !login;
  const api = (env.MOMENT_API_URL || '').replace(/\/$/, '');
  const sign = api && signer({ side: 'arena', version: 'arena-hmac-v1', keys: parseKeys(env.ARENA_TO_MOMENT_KEYS) });
  const verify = verifier({ side: 'moment', version: 'moment-hmac-v1', keys: parseKeys(env.MOMENT_TO_ARENA_KEYS) });
  // one signed POST to Moment; a retry gets a fresh nonce but carries the same contract / run identity in its body
  const post = async (p, payload) => {
    const raw = JSON.stringify(payload);
    const r = await f(api + p, { method: 'POST', headers: { 'content-type': 'application/json', ...sign({ method: 'POST', path: p, raw }) }, body: raw, signal: AbortSignal.timeout(15000) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  return {
    publicUrl, secure: publicUrl.startsWith('https://'), login, devLogin, env: env.MOMENT_ENV || 'dev', verify,
    syncContract: sign ? index => post(CONTRACTS_PATH, index) : null,
    dispatchDemo: sign ? run => post(DISPATCH_PATH, { demo_run_id: run.id, external_contract_link_id: run.moment_id }) : null,
  };
}

module.exports = { momentConfig, CONTRACTS_PATH, DISPATCH_PATH, EVENTS_PATH };
