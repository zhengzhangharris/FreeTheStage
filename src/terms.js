// The deal's terms as canonical JSON (sorted keys, no whitespace) and its sha256. At open the contract stores the hash of
// the item and the resolved clauses (no prices, no private ranges); at settlement the referee publishes the full terms on
// HCS and the contract stores the hash of exactly that message, so anyone can check one against the other.
const crypto = require('node:crypto');
const ids = require('./agent-ids.js');

const sorted = v => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const canonical = v => JSON.stringify(sorted(v));
const sha256 = s => '0x' + crypto.createHash('sha256').update(s).digest('hex');
const cut = (s, n) => String(s ?? '').slice(0, n);
const uaid = id => (id ? ids[id]?.uaid ?? id : null);

function opening({ loot = {} }, { terms = [] }) {
  const image = /^\/uploads\/([0-9a-f]{64})\.jpg$/.exec(loot.img || '')?.[1] ?? null;
  return {
    v: 7, item: { name: cut(loot.name, 40), desc: cut(loot.desc, 140), details: cut(loot.details, 280), image },
    clauses: terms.slice(0, 6).map(t => ({ label: cut(t.label, 40), value: t.value === 'yes' ? 'yes' : 'no', by: t.by })),
  };
}

function settled(open, { contract, id, deal, price, units, seller, buyer, rules, grades }) {
  const { firstMover, mode, rounds, objective, minPrice, maxPrice } = rules;
  return {
    ...open, termsHash: sha256(canonical(open)), contract, deal: id, result: deal ? 'deal' : 'no deal',
    price: deal ? { dollars: price, units, hbar: units / 100 } : null, seller: uaid(seller), buyer: uaid(buyer), referee: uaid('referee'),
    rules: { firstMover, mode, rounds, objective, minPrice, maxPrice }, grades,
  };
}

module.exports = { canonical, sha256, opening, settled };
