// Deal contract as a native Hedera Token Service NFT: after a deal settles, the referee (operator: treasury and supply key)
// mints one serial and sends it to the seller agent (associated once by scripts/create-nft.js). Off without HTS_NFT_TOKEN_ID.
const { Client, PrivateKey, TokenMintTransaction, TransferTransaction, NftId, TokenId } = require('@hashgraph/sdk');

const txUrl = record => `https://hashscan.io/testnet/transaction/${record.consensusTimestamp.toString()}`;

function contractNft() {
  const token = process.env.HTS_NFT_TOKEN_ID;
  if (!token) return null;
  const op = process.env.HEDERA_ACCOUNT_ID;
  const client = Client.forTestnet().setOperator(op, PrivateKey.fromStringECDSA(process.env.HEDERA_PRIVATE_KEY));
  // metadata is at most 100 bytes on HTS: a compact line that points at the full record on HCS
  async function mint(metadata, to) {
    const bytes = Buffer.from(metadata);
    if (bytes.length > 100) throw new Error(`NFT metadata is ${bytes.length} bytes (max 100)`);
    const m = await (await new TokenMintTransaction().setTokenId(token).setMetadata([bytes]).execute(client)).getRecord(client);
    const serial = m.receipt.serials[0].toNumber();
    const t = await (await new TransferTransaction().addNftTransfer(new NftId(TokenId.fromString(token), serial), op, to).execute(client)).getRecord(client);
    return { token, serial, url: `https://hashscan.io/testnet/token/${token}/${serial}`, mintTx: txUrl(m), transferTx: txUrl(t) };
  }
  return { token, mint };
}

module.exports = { contractNft };
