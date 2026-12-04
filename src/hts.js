// Deal contract as a native Hedera Token Service NFT, through Hedera Agent Kit: after a deal settles, the referee (treasury
// and supply key) mints one serial; the seller agent associates the collection from its own account if it has not yet;
// the referee then transfers the NFT to it. Off without HTS_NFT_TOKEN_ID.
const { signer } = require('./kit.js');

const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';

function contractNft() {
  const token = process.env.HTS_NFT_TOKEN_ID;
  if (!token) return null;
  const associated = account => fetch(`${MIRROR}/accounts/${account}/tokens?token.id=${token}`).then(r => r.json()).then(j => j.tokens?.length > 0);
  // metadata is at most 100 bytes on HTS: a compact line that points at the full record on HCS
  async function mint(metadata, seller) {
    if (Buffer.byteLength(metadata) > 100) throw new Error(`NFT metadata is ${Buffer.byteLength(metadata)} bytes (max 100)`);
    const to = process.env[`AGENT_${seller.toUpperCase()}_ACCOUNT_ID`], txs = [];
    const m = await signer('referee')('mint_non_fungible_token_tool', { tokenId: token, uris: [metadata] });
    const serial = m.serials[0];
    txs.push({ label: `Contract NFT minted on HTS (${token} #${serial})`, url: m.url });
    if (!(await associated(to))) txs.push({ label: `${seller} associates the NFT collection`, url: (await signer(seller)('associate_token_tool', { tokenIds: [token] })).url });
    const t = await signer('referee')('transfer_non_fungible_token_tool', { tokenId: token, recipients: [{ recipientId: to, serialNumber: serial }] });
    txs.push({ label: `Contract NFT sent to the seller (${seller})`, url: t.url });
    return { token, serial, url: `https://hashscan.io/testnet/token/${token}/${serial}`, txs };
  }
  return { token, mint };
}

module.exports = { contractNft };
