// Local agent server: serves the page and runs the agents' decisions (OpenAI with OPENAI_API_KEY, or Claude with ANTHROPIC_API_KEY).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { playRound, openaiModel, claudeModel, scriptedModel } = require('./src/agents.js');
const { decisionLog } = require('./src/hcs.js');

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
const hcs = decisionLog();
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const readJson = req => new Promise((ok, no) => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => { try { ok(JSON.parse(b)); } catch (e) { no(e); } }); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, ai: AI, hcs: hcs?.url || null });
    if (req.method === 'POST' && url.pathname === '/api/round') {
      const ctx = await readJson(req), events = await playRound(ctx, model);
      hcs?.logRound(ctx.negotiation ?? null, ctx.round, events);
      return send(res, 200, events);
    }
    // static: only the page and its scripts, never .env or anything else in the folder
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (req.method === 'GET' && (file === 'index.html' || /^src\/[\w-]+\.js$/.test(file))) return send(res, 200, fs.readFileSync(path.join(__dirname, file)), TYPES[path.extname(file)]);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    send(res, 500, { error: err.message });
  }
}).listen(PORT, () => console.log(`Auction Arena on http://localhost:${PORT} (agents: ${AI})`));
