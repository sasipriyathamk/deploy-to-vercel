# Deepnets x402 in token details

Four mint-scoped read endpoints: token-safety, token-safety-history, social-research,
holder-graph. See https://deepnets.ai/api-docs. The other basic endpoints are not
wired until their token/wallet/network parameters are confirmed; $0.15 holder-analysis
and token-details are intentionally excluded.

The details panel makes no provider calls on load. Each explicit fetch requires the
existing Keel write passcode, a user's confirmation, and a server-side reservation.
A successful report is reused for 30 minutes; failed or pending attempts also
block duplicates during that interval. A database-serialized rolling 24-hour
ceiling of 100 attempts bounds the potential USDC debit to $1. Failed or
ambiguous settlement is never automatically retried. Raw JSON and retrieval time
are stored separately from manual Deepnets reviews and immutable Keel lock scores.

## Activation (operator only)
- Deploy normally with the existing Vercel project; migration 0060 is additive.
- Set DEEPNETS_X402_PRIVATE_KEY as a sensitive server environment variable
  containing the base58-encoded 64-byte keypair of a new, low-balance dedicated
  Solana payment wallet. Never use a primary trading wallet or put keys in chat.
  Fund the dedicated account with a small amount of mainnet USDC.
- Keep KEEL_WRITE_PASSCODE configured. Optionally set DEEPNETS_X402_RPC_URL to a
  trusted mainnet RPC if the SDK default is unavailable.
- The route only accepts x402 v2 exact mainnet USDC quotes for 10,000 base units,
  Deepnets' published treasury, and the exact requested URL. It rejects split
  transfers, unsponsored fees, redirects, and unrecognized routes. It submits a
  signed payment at most once. Payment challenge and actual response compatibility
  must be checked with a single authorized $0.01 smoke call before broader use.

No cron, new external paid queries in the scoring pipeline, or confidence changes.
