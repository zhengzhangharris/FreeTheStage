#!/usr/bin/env bash
# Deploys contracts/Mechanism.sol to Hedera testnet using the values in .env (never commit .env).
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
forge create contracts/Mechanism.sol:Mechanism --rpc-url "$HEDERA_RPC_URL" --private-key "$HEDERA_PRIVATE_KEY" --broadcast "$@"
