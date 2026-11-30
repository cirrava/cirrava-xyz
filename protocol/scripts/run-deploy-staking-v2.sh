#!/usr/bin/env bash
# Deploys SafetyModuleV2 ($CIRRAVA staking). Owner = timelock, guardian and rewards = Safe; this wallet only pays gas.
# Asks for the DEPLOYER wallet's private key (any wallet with a little ETH for gas, e.g. 0xa319…0BA1) without showing it.
#   bash scripts/run-deploy-staking-v2.sh       → checks only (nothing sent)
#   bash scripts/run-deploy-staking-v2.sh deploy   → real transactions on Robinhood Chain mainnet
# The key lives only inside this process: not on screen, not in shell history, gone when it exits.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "Tempel private key wallet yang membayar gas (misal 0xa319…0BA1) — Ctrl+Shift+V atau klik kanan → Paste, lalu Enter."
echo "Tidak ada yang tampil saat menempel — itu normal."
printf "> "
IFS= read -rs KEY
echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
KEY="${KEY#0x}"
if ! [[ "$KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "Key tidak valid: terbaca ${#KEY} karakter (harus 64 karakter hex)."
  exit 1
fi
echo "Key diterima."
export DEPLOYER_KEY="0x$KEY"
unset KEY

if [ "${1:-}" = "deploy" ]; then
  echo
  echo "Ini TRANSAKSI SUNGGUHAN di Robinhood Chain mainnet (memakai ETH untuk gas, tidak bisa dibatalkan)."
  read -rp "Ketik  STAKING2  untuk lanjut: " ok
  [ "$ok" = "STAKING2" ] || { echo "Dibatalkan."; exit 1; }
  CONFIRM_MAINNET=yes npx hardhat run scripts/deploy-staking-v2.js --network robinhood
else
  npx hardhat run scripts/deploy-staking-v2.js --network robinhood
fi
