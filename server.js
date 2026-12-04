// Local agent server: serves the page and runs the agents' decisions (OpenAI with OPENAI_API_KEY, or Claude with ANTHROPIC_API_KEY).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { playRound, openaiModel, claudeModel, scriptedModel } = require('./src/agents.js');
const { decisionLog } = require('./src/hcs.js');
const { contractNft } = require('./src/hts.js');
const { chain: makeChain } = require('./src/onchain.js');

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch {}
const PORT = +process.env.PORT || 8000;
let model = scriptedModel, AI = 'scripted (no model key in .env)';
if (process.env.OPENAI_API_KEY) {
  AI = process.env.OPENAI_MODEL || 'gpt-6-luna';
  model = openaiModel(process.env.OPENAI_API_KEY, AI);
} else if (process.env.ANTHROPIC_API_KEY) {
  const Anthropic = require('@anthropic-ai/sdk');
  model = claudeModel(new Anthropic());
  AI = 'claude-haiku-5-5';
}
const hcs = decisionLog(), chain = makeChain(), nft = chain && contractNft();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const readJson = req => new Promise((ok, no) => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } }); });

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
      if (url.pathname === '/api/open') {
        if (!chain) return send(res, 200, { key: null });
        const r = chain.open(body);
        return send(res, 200, { key: r.key });
      }
      if (url.pathname === '/api/round') {
        const events = await playRound(body, model);
        hcs?.logRound(body.key ?? null, body.round, events);
        if (run) chain.bids(run, body.round, events);
        return send(res, 200, events);
      }
      if (url.pathname === '/api/finish' && run) { chain.finish(run); return send(res, 200, { ok: true }); }
      if (url.pathname === '/api/settle' && run) {
        chain.settle(run, body, async (ok, units) => {
          const id = run.id.toString(), rec = await hcs?.submit({ n: run.key, id, act: body.deal ? 'settled' : 'no deal', price: body.deal ? body.price : null, grades: body.grades });
          if (rec) run.txs.push({ label: 'Result recorded on the HCS decision log', url: rec.url });
          if (!ok || !body.deal || !nft) return;
          const seller = run.sells ? run.me : body.winner, g = body.grades;
          run.nft = await nft.mint(`ARENA v5 #${id} ${units}u ${g.seller}${g.buyer}${rec ? ` hcs:${rec.transactionId}` : ''}`, process.env[`AGENT_${seller.toUpperCase()}_ACCOUNT_ID`]);
          run.txs.push({ label: `Contract NFT minted on HTS (${nft.token} #${run.nft.serial})`, url: run.nft.mintTx }, { label: `Contract NFT sent to the seller (${seller})`, url: run.nft.transferTx });
        });
        return send(res, 200, { ok: true });
      }
      if (url.pathname === '/api/revenue' && run) { chain.revenue(run, body.amount); return send(res, 200, { ok: true }); }
    }
    // static: only the page and its scripts, never .env or anything else in the folder
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (req.method === 'GET' && (file === 'index.html' || /^src\/[\w-]+\.js$/.test(file))) return send(res, 200, fs.readFileSync(path.join(__dirname, file)), TYPES[path.extname(file)]);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
}).listen(PORT, () => console.log(`Auction Arena on http://localhost:${PORT} (agents: ${AI})`));
