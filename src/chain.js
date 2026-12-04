// Hedera testnet link for the Mechanism contract. Optional: the game runs offline without it.
// Classic script in the browser (window.Chain); require() in node with ethers passed in.
(function (root) {
  const ADDRESS = '0x9Df522865495F97D08F584C8B9b2aFDb2aa926a2';
  const ETHERS = 'https://cdn.jsdelivr.net/npm/ethers@6.13.4/dist/ethers.umd.min.js';
  const ETHERS_SRI = 'sha384-6Zl0Pc8zjSz8KvmNeXRvUQgY4ryFb+BwDvKCmLYcBME0joAaru491tQgi9B7zsMM';
  const NET = { chainId: '0x128', chainName: 'Hedera Testnet', rpcUrls: ['https://testnet.hashio.io/api'],
    nativeCurrency: { name: 'HBAR', symbol: 'HBAR', decimals: 18 }, blockExplorerUrls: ['https://hashscan.io/testnet'] };
  const RULES = '(uint32 rounds,uint256 minPrice,uint256 maxPrice,uint256 step)';
  const ABI = [
    `function create(address seller,address buyer,${RULES} rules) returns (uint256)`,
    'function commit(uint256 id,bytes32 c)',
    'function commitment(uint256 value,bytes32 salt) pure returns (bytes32)',
    `event Created(uint256 indexed id,address indexed seller,address indexed buyer,${RULES} rules)`,
  ];
  const txUrl = h => 'https://hashscan.io/testnet/transaction/' + h;

  const commitment = (e, value, salt) => e.solidityPackedKeccak256(['uint256', 'bytes32'], [value, salt]);
  // demo stand-in address for a rival agent (no key behind it)
  const agentAddress = (e, id) => e.getAddress(e.dataSlice(e.id('arena-agent:' + id), 12));

  // create a negotiation with the solver's public rules, then seal the user's value
  async function seal(e, signer, { role, value, rules, rivalId }) {
    const c = new e.Contract(ADDRESS, ABI, signer), me = await signer.getAddress(), rival = agentAddress(e, rivalId);
    const [seller, buyer] = role === 'sell' ? [me, rival] : [rival, me];
    const create = await c.create(seller, buyer, [rules.rounds, rules.minPrice, rules.maxPrice, rules.step]);
    const log = (await create.wait()).logs.map(l => { try { return c.interface.parseLog(l); } catch { return null; } }).find(l => l?.name === 'Created');
    const id = log.args.id, salt = e.hexlify(e.randomBytes(32)), hash = commitment(e, value, salt);
    try { root.localStorage?.setItem('arena:seal:' + id, JSON.stringify({ value, salt })); } catch {}
    const commit = await c.commit(id, hash);
    await commit.wait();
    return { id: id.toString(), salt, commitment: hash, createTx: create.hash, commitTx: commit.hash };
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

  const api = { ADDRESS, ABI, NET, txUrl, commitment, agentAddress, seal, connect,
    get connected() { return !!signer; }, sealMine: o => seal(root.ethers, signer, o) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Chain = api;
})(this);
