// Registers the Arena as an OAuth client with a Moment issuer (dynamic client registration, RFC 7591), as a public client
// (token auth `none` + PKCE, which is what Moment's discovery offers). Prints the client id for .env. Run it once per
// environment, and only with the Moment team's OK: it creates a client on their server.
//   node scripts/register-moment-client.js <issuer> <arena public url>
// e.g. node scripts/register-moment-client.js https://moment-backend-dev-development.up.railway.app/api/v1/oauth2/mcp http://localhost:8000
const [issuer, publicUrl] = process.argv.slice(2);
if (!issuer || !publicUrl) { console.error('usage: node scripts/register-moment-client.js <issuer> <arena public url>'); process.exit(1); }

(async () => {
  const meta = await (await fetch(issuer.replace(/\/$/, '') + '/.well-known/openid-configuration')).json();
  if (meta.issuer !== issuer) throw new Error(`discovery says issuer ${meta.issuer}`);
  if (!meta.registration_endpoint) throw new Error('this issuer has no registration endpoint: ask Moment to register the client');
  const redirect = new URL('/auth/moment/callback', publicUrl).toString();
  const r = await fetch(meta.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    client_name: 'Auction Arena', redirect_uris: [redirect], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'openid' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`registration refused (${r.status}): ${JSON.stringify(j).slice(0, 300)}`);
  console.log(`Registered. Put these in .env:\n\nARENA_PUBLIC_URL=${publicUrl}\nMOMENT_ISSUER=${issuer}\nMOMENT_CLIENT_ID=${j.client_id}\nMOMENT_TOKEN_AUTH=none\n# redirect URI: ${redirect}`);
})().catch(e => { console.error(e.message); process.exit(1); });
