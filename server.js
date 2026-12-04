// Local agent server: serves the page and runs the agents' decisions (OpenAI with OPENAI_API_KEY; scripted agents without it).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { playRound, openaiModel, scriptedModel, externalModel } = require('./src/agents.js');
const { decisionLog } = require('./src/hcs.js');
const { contractNft } = require('./src/hts.js');
const { chain: makeChain } = require('./src/onchain.js');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}
const PORT = +process.env.PORT || 8000;
let model = scriptedModel, AI = 'scripted (no model key in .env)';
if (process.env.OPENAI_API_KEY) {
  AI = process.env.OPENAI_MODEL || 'gpt-6-luna';
  model = openaiModel(process.env.OPENAI_API_KEY, AI);
}
const hcs = decisionLog(), chain = makeChain(), nft = chain && contractNft();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const readJson = req => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } }); });
// a user's own agent: an HTTPS endpoint, or plain http on this machine only
const ownAgents = agents => Object.fromEntries(Object.entries(agents || {}).map(([id, a]) => [id, a?.ext]).filter(([, x]) =>
  /^(https:\/\/[^\s]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/[^\s]*)?)$/.test(x?.url || '')).map(([id, x]) => [id,
  { name: String(x.name || 'own agent').slice(0, 30), uaid: /^uaid:[\w:;=.\-]{1,200}$/.test(x.uaid || '') ? x.uaid : null, model: null, url: x.url }]));
const UPLOADS = path.join(__dirname, 'uploads');
// a custom loot photo: a JPEG data URL already shrunk in the browser; stored once under uploads/<sha256>.jpg
function saveUpload(data) {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data || ''), buf = m && Buffer.from(m[1], 'base64');
  if (!buf || buf[0] !== 0xff || buf[1] !== 0xd8 || buf.length > 300 * 1024) throw new Error('expected a JPEG up to 300 KB');
  const sha = require('node:crypto').createHash('sha256').update(buf).digest('hex');
  fs.mkdirSync(UPLOADS, { recursive: true });
  fs.writeFileSync(path.join(UPLOADS, sha + '.jpg'), buf);
  return { url: `/uploads/${sha}.jpg`, sha };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/api/health')
      return send(res, 200, { ok: true, ai: AI, hcs: hcs?.url || null, chain: chain ? chain.ADDRESS : null });
    if (req.method === 'GET' && url.pathname === '/api/run') {
      const run = chain?.runs.get(url.searchParams.get('key'));
      return run ? send(res, 200, chain.status(run)) : send(res, 404, { error: 'no run' });
    }
    if (req.method === 'POST') {
      const body = await readJson(req), run = chain?.runs.get(body.key);
      if (url.pathname === '/api/upload') {
        try { return send(res, 200, saveUpload(body.data)); } catch (err) { return send(res, 400, { error: err.message }); }
      }
      if (url.pathname === '/api/open') {
        if (!chain) return send(res, 200, { key: null });
        const r = chain.open(body);
        return send(res, 200, { key: r.key });
      }
      if (url.pathname === '/api/round') {
        const own = ownAgents(body.agents);
        for (const o of Object.values(own)) o.model = externalModel(o.url, o.name, model);
        const events = await playRound(body, req => (own[req.ctx.id]?.model || model)(req));
        hcs?.logRound(body.key ?? null, body.round, events, own);
        if (run) chain.bids(run, body.round, events);
        return send(res, 200, events);
      }
      if (url.pathname === '/api/finish' && run) { chain.finish(run); return send(res, 200, { ok: true }); }
      if (url.pathname === '/api/settle' && run) {
        // the full terms JSON (its sha256 is in the settle tx) goes on the HCS log; the contract NFT points to that message
        chain.settle(run, body, async (ok, units, json) => {
          const id = run.id.toString(), rec = await hcs?.submit(json);
          if (rec) { run.termsTx = rec.transactionId; run.txs.push({ label: 'Full deal terms published on HCS (sha256 stored in the contract)', url: rec.url }); }
          if (!ok || !body.deal || !nft) return;
          const seller = run.sells ? run.me : body.winner, g = body.grades;
          run.nft = await nft.mint(`ARENA v7 #${id} ${units}u ${g.seller}${g.buyer}${rec ? ` terms:${rec.transactionId}` : ''}`, seller);
          run.txs.push(...run.nft.txs);
        });
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/revenue' && run) { chain.revenue(run, body.amount); return send(res, 200, { ok: true }); }
    }
    if (req.method === 'GET' && /^\/uploads\/[0-9a-f]{64}\.jpg$/.test(url.pathname)) {
      const f = path.join(__dirname, url.pathname);
      return fs.existsSync(f) ? send(res, 200, fs.readFileSync(f), 'image/jpeg') : send(res, 404, { error: 'not found' });
    }
    // static: only the page, its scripts and uploaded loot photos, never .env or anything else in the folder
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (req.method === 'GET' && (file === 'index.html' || /^src\/[\w-]+\.js$/.test(file))) return send(res, 200, fs.readFileSync(path.join(__dirname, file)), TYPES[path.extname(file)]);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
}).listen(PORT, () => console.log(`Auction Arena on http://localhost:${PORT} (agents: ${AI})`));
