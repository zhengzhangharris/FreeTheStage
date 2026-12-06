// Login with Moment (OpenID Connect, authorization code + S256 PKCE). The server keeps the client secret, the PKCE verifier
// and every token; the browser only ever sees a redirect and, at the end, its own host-only session cookie. An Arena account
// is bound to the verified (iss, sub) of the ID token; only `openid` is requested (no email, name or picture).
// Config (all server-side): MOMENT_ISSUER, MOMENT_CLIENT_ID, MOMENT_CLIENT_SECRET, MOMENT_RESOURCE, ARENA_PUBLIC_URL.
const crypto = require('node:crypto');

const b64u = buf => Buffer.from(buf).toString('base64url');
const rand = (n = 32) => b64u(crypto.randomBytes(n));
const TX_TTL = 10 * 60 * 1000, SKEW = 60;
// JWS algorithms we accept and how node verifies each; never `none` or a shared-secret HS* (the client secret is not a signing key here)
const ALGS = {
  RS256: { hash: 'sha256' }, RS384: { hash: 'sha384' }, RS512: { hash: 'sha512' },
  PS256: { hash: 'sha256', pss: true }, PS384: { hash: 'sha384', pss: true },
  ES256: { hash: 'sha256', dsa: 'ieee-p1363' }, ES384: { hash: 'sha384', dsa: 'ieee-p1363' }, EdDSA: { hash: null },
};

function verifyJws(token, jwks) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('id_token is not a JWS');
  const head = JSON.parse(Buffer.from(parts[0], 'base64url')), claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
  const A = ALGS[head.alg];
  if (!A) throw new Error(`id_token alg ${head.alg} not accepted`);
  const keys = (jwks.keys || []).filter(k => (!head.kid || k.kid === head.kid) && (!k.use || k.use === 'sig'));
  if (!keys.length) throw new Error('no signing key for this id_token');
  const data = Buffer.from(parts[0] + '.' + parts[1]), sig = Buffer.from(parts[2], 'base64url');
  const ok = keys.some(jwk => {
    try {
      const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      return crypto.verify(A.hash, data, { key, ...(A.pss && { padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }), ...(A.dsa && { dsaEncoding: A.dsa }) }, sig);
    } catch { return false; }
  });
  if (!ok) throw new Error('id_token signature does not verify');
  return claims;
}

// the ID token checks of OIDC Core 3.1.3.7: issuer, audience (and azp), expiry, issued-at and our nonce
function checkClaims(c, { issuer, clientId, nonce, now = Date.now() / 1000 }) {
  if (c.iss !== issuer) throw new Error('id_token issuer mismatch');
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(clientId)) throw new Error('id_token audience mismatch');
  if (aud.length > 1 && c.azp !== clientId) throw new Error('id_token azp mismatch');
  if (!Number.isFinite(c.exp) || c.exp < now - SKEW) throw new Error('id_token expired');
  if (Number.isFinite(c.iat) && c.iat > now + SKEW) throw new Error('id_token issued in the future');
  if (!nonce || c.nonce !== nonce) throw new Error('id_token nonce mismatch');
  if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) throw new Error('id_token has no subject');
  return { iss: c.iss, sub: c.sub };
}

function momentLogin({ issuer, clientId, clientSecret, resource, publicUrl, scope = 'openid', tokenAuth = 'client_secret_basic', fetch: f = fetch, now = Date.now } = {}) {
  if (!issuer || !clientId || !publicUrl) return null;
  const redirectUri = new URL('/auth/moment/callback', publicUrl).toString();
  const pending = new Map(); // state -> { verifier, nonce, at, back }
  let meta = null, jwks = null, jwksAt = 0;
  const discover = async () => {
    if (meta) return meta;
    const r = await f(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration');
    if (!r.ok) throw new Error(`discovery failed (${r.status})`);
    const m = await r.json();
    if (m.issuer !== issuer) throw new Error('discovery issuer mismatch');
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(m[k] || '')) throw new Error(`discovery has no usable ${k}`);
    return (meta = m);
  };
  const keys = async (fresh) => {
    if (jwks && !fresh && now() - jwksAt < 3600e3) return jwks;
    const r = await f((await discover()).jwks_uri);
    if (!r.ok) throw new Error(`jwks fetch failed (${r.status})`);
    jwksAt = now();
    return (jwks = await r.json());
  };
  const sweep = () => { for (const [s, t] of pending) if (now() - t.at > TX_TTL) pending.delete(s); };

  // step 1: a fresh state, nonce and PKCE verifier, kept on the server; the browser goes to Moment's authorize endpoint
  // back: where to land after login, only a contract's own link (anything else lands on the home page)
  async function start({ back } = {}) {
    sweep();
    const m = await discover(), state = rand(), nonce = rand(), verifier = rand(48);
    pending.set(state, { verifier, nonce, at: now(), back: /^\/(sell|contracts|bid\/[\w-]{1,24}|game\/[\w-]{1,24}|contracts\/[0-9a-f-]{36}(\?version=\d{1,6})?)$/.test(back || '') ? back : null });
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state, nonce,
      code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', ...(resource && { resource }) });
    return { url: `${m.authorization_endpoint}?${q}`, state };
  }

  // step 2: the callback. `bound` is the state from this browser's short-lived cookie (it must match: no login CSRF).
  // iss: the authorization response's `iss` parameter (RFC 9207), checked when the issuer sends it (Moment does)
  async function callback({ code, state, error, bound, iss }) {
    sweep();
    if (error) throw new Error(`Moment says: ${String(error).slice(0, 80)}`);
    const tx = state && pending.get(state);
    if (!tx || state !== bound) throw new Error('login session expired or not started in this browser; try again');
    pending.delete(state); // one use only
    if (!code) throw new Error('no authorization code');
    const m = await discover();
    if ((iss != null || m.authorization_response_iss_parameter_supported) && iss !== issuer) throw new Error('authorization response from another issuer');
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: tx.verifier, ...(resource && { resource }) });
    const head = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    // public client (token auth `none`, what Moment's discovery offers): client_id in the body, no secret
    if (tokenAuth === 'none') body.set('client_id', clientId);
    else if (clientSecret && tokenAuth === 'client_secret_basic') head.authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64');
    else { body.set('client_id', clientId); if (clientSecret) body.set('client_secret', clientSecret); }
    const r = await f(m.token_endpoint, { method: 'POST', headers: head, body });
    const tok = await r.json().catch(() => ({}));
    if (!r.ok || !tok.id_token) throw new Error(`token exchange failed (${r.status}${tok.error ? ': ' + String(tok.error).slice(0, 60) : ''})`);
    let claims;
    try { claims = verifyJws(tok.id_token, await keys()); }
    catch (e) { if (!/signing key|signature/.test(e.message)) throw e; claims = verifyJws(tok.id_token, await keys(true)); } // key rotation
    return { ...checkClaims(claims, { issuer, clientId, nonce: tx.nonce, now: now() / 1000 }), back: tx.back };
  }

  return { issuer, redirectUri, start, callback };
}

module.exports = { momentLogin, verifyJws, checkClaims };
