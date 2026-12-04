// Hedera testnet link for the Mechanism contract. Optional: the game runs offline without it.
// Classic script in the browser (window.Chain); require() in node with ethers passed in.
(function (root) {
  const ADDRESS = '0x407DC2Ec7bB3D2D24c24AD89555934333EED1b67';
  const ETHERS = 'https://cdn.jsdelivr.net/npm/ethers@6.13.4/dist/ethers.umd.min.js';
  const ETHERS_SRI = 'sha384-6Zl0Pc8zjSz8KvmNeXRvUQgY4ryFb+BwDvKCmLYcBME0joAaru491tQgi9B7zsMM';
  const NET = { chainId: '0x128', chainName: 'Hedera Testnet', rpcUrls: ['https://testnet.hashio.io/api'],
    nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, blockExplorerUrls: ['https://hashscan.io/testnet'] };
  const RULES = '(uint32 rounds,uint256 minPrice,uint256 maxPrice,uint256 step)';
  const ABI = [
    `function open(address seller,address buyer,${RULES} rules,bytes32 sellerCommit,bytes32 buyerCommit) returns (uint256)`,
    'function settle(uint256 id,bool deal,uint256 price,bytes1 sellerGrade,bytes1 buyerGrade,(uint8 round,address bidder,uint256 price)[] bids)',
    'function reveal(uint256 id,uint256 value,bytes32 salt)',
    'function reportRevenue(uint256 id,uint256 amount)',
    'function commitment(uint256 value,bytes32 salt) pure returns (bytes32)',
    'function tokenURI(uint256 id) view returns (string)',
    'function ownerOf(uint256 id) view returns (address)',
    `event Created(uint256 indexed id,address indexed seller,address indexed buyer,${RULES} rules)`,
  ];
  const txUrl = h => 'https://hashscan.io/testnet/transaction/' + h;

  const commitment = (e, value, salt) => e.solidityPackedKeccak256(['uint256', 'bytes32'], [value, salt]);
  // demo stand-in address for a rival agent or the rival side (no key behind it)
  const agentAddress = (e, id) => e.getAddress(e.dataSlice(e.id('arena-agent:' + id), 12));
  const contract = (e, runner) => new e.Contract(ADDRESS, ABI, runner);
  const envelope = (e, value) => ({ value, salt: e.hexlify(e.randomBytes(32)) });

  // one tx: public rules + the user's sealed value + the rival side's sealed value (referee seals for the stand-in)
  async function open(e, signer, { role, value, rivalValue, rules }) {
    const c = contract(e, signer), me = await signer.getAddress(), rival = agentAddress(e, 'rival-side');
    const mine = envelope(e, value), theirs = envelope(e, rivalValue), sell = role === 'sell';
    const [s, b] = sell ? [mine, theirs] : [theirs, mine];
    const tx = await c.open(sell ? me : rival, sell ? rival : me, [rules.rounds, rules.minPrice, rules.maxPrice, rules.step],
      commitment(e, s.value, s.salt), commitment(e, b.value, b.salt));
    const id = (await tx.wait()).logs.map(l => { try { return c.interface.parseLog(l); } catch { return null; } }).find(l => l?.name === 'Created').args.id.toString();
    try { root.localStorage?.setItem('arena:seal:' + id, JSON.stringify({ mine, theirs })); } catch {}
    return { id, openTx: tx.hash, mine };
  }

  // one tx after bidding: bid log + outcome + grades (+ contract NFT on a deal)
  async function settle(e, signer, { id, deal, price, grades, bids }) {
    const g = x => e.hexlify(e.toUtf8Bytes(x));
    const tx = await contract(e, signer).settle(id, deal, deal ? price : 0, g(grades.seller), g(grades.buyer),
      bids.map(b => [b.round, agentAddress(e, b.who), b.price]));
    await tx.wait();
    return tx.hash;
  }

  async function reveal(e, signer, { id, value, salt }) {
    const tx = await contract(e, signer).reveal(id, value, salt);
    await tx.wait();
    return tx.hash;
  }

  // MOCK Moment oracle: report made-up ticket revenue; the contract emits the split (no funds move)
  async function reportRevenue(e, signer, { id, amount }) {
    const tx = await contract(e, signer).reportRevenue(id, amount);
    await tx.wait();
    return tx.hash;
  }

  const loadEthers = () => root.ethers ? Promise.resolve(root.ethers) : new Promise((ok, no) => {
    const s = Object.assign(document.createElement('script'), { src: ETHERS, integrity: ETHERS_SRI, crossOrigin: 'anonymous' });
    s.onload = () => ok(root.ethers); s.onerror = () => no(new Error('could not load ethers'));
    document.head.append(s);
  });

  let signer = null;
  async function connect() {
    if (!root.ethereum) throw new Error('No wallet found. Install MetaMask.');
    const e = await loadEthers();
    await root.ethereum.request({ method: 'eth_requestAccounts' });
    try {
      await root.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: NET.chainId }] });
    } catch (err) {
      if (err.code !== 4902) throw err;
      await root.ethereum.request({ method: 'wallet_addEthereumChain', params: [NET] });
    }
    signer = await new e.BrowserProvider(root.ethereum).getSigner();
    return signer.getAddress();
  }

  const api = { ADDRESS, ABI, NET, txUrl, commitment, agentAddress, open, settle, reveal, reportRevenue, connect,
    get connected() { return !!signer; }, mine: (fn, o) => api[fn](root.ethers, signer, o) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Chain = api;
})(this);
