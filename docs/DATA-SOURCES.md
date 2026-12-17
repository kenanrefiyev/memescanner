# Data sources

Checked against the live services on 13 December 2026.

| Source | Used for | Key | Notes |
| --- | --- | --- | --- |
| DEX Screener | Prices, volume, liquidity, trades, discovery, project links | No | Only pools quoted in SOL, USDC or USDT are used |
| GeckoTerminal | Candles, trending pools, holder fallback | No | About 10 requests per minute were accepted. The app uses 6, plus 2 reserved for manual analysis |
| RugCheck | Security report, holders, liquidity lock | No | Ready reports arrive in about 0.3 s. Otherwise it answers "unable to generate report" after 3 to 30 s, also for large tokens, so the app stops waiting after 5 s and retries 5 minutes later |
| Solana RPC | Mint and freeze authority, read from the chain | No | |
| CoinGecko | Community votes | No | Tokens above $5M market cap only. Values of 0, 50 and 100 are ignored as too few votes |
| alternative.me | Fear & Greed Index | No | |
| RSS | News | No | Cointelegraph, Decrypt, The Block, CryptoSlate, Cryptonews, The Defiant |
| CryptoPanic | More news | Yes | Not tested with a real key |
| GeckoTerminal trades | Top Traders without a key | No | The last 300 trades of the main pool, which can be minutes or a day |
| Birdeye | Top Traders over 24 hours | Yes | Free plan. Not tested with a real key |
| Solscan Pro | Holder count | Yes | The public endpoint no longer exists. Not tested with a real key |
| Gemini, Groq, OpenRouter | Explanations | Yes | Free tiers. Request format tested with simulated answers, not with real keys |
| DeepSeek | Explanations | Yes | Paid, only when selected explicitly. Not tested with a real key |

## Known gaps

- When RugCheck has no report, liquidity lock is shown as unavailable and holder figures come from GeckoTerminal, which may include pools.
- CoinGecko's news endpoint is limited to paying customers, so it is not used.
- Free limits allow about four full analyses per scan. Prices on screen refresh every 20 seconds.
- News is matched to a token by name only above $5M market cap, because anyone can launch a token with a famous name.
