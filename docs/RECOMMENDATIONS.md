# How a recommendation is made

`backend/engine/decide.ts` decides. It is deterministic, and the AI cannot override it upwards.

1. **Disqualifying findings.** Any one of these gives AVOID, or SELL if a simulated position is open: active mint or freeze authority,
   rugged, transfer tax above 5%, a dominant wallet, concentrated supply, a RugCheck "danger" finding, liquidity under $5,000,
   many buys with almost no sells, a 60% drop in 24 hours, mostly unlocked liquidity in a pool younger than 14 days.
2. **Score.** Starts at 50 and moves with trend (9/30 moving averages), RSI, momentum, volume change, buy/sell share, liquidity, age and market mood.
3. **BUY** also requires an uptrend, at least 31 recent candles, fresh prices, verified authorities and known holder concentration. Missing data blocks a BUY.

| Result | Meaning |
| --- | --- |
| BUY | All entry conditions are met |
| SELL | You hold a simulated position and it broke its invalidation level, scored very low, or got a disqualifying finding |
| HOLD | No signal strong enough to act on. Also used for weak tokens you do not hold |
| AVOID | At least one disqualifying finding |

The dominant-wallet rule is deliberately strict: an exchange wallet that RugCheck has not labelled also triggers it.

SELL appears only for tokens with an open paper position.

**Confidence** measures how strong and complete the evidence is. It is not a probability of profit and is capped at 95%.

**Entry and invalidation levels** are swing highs and lows from real candles. If there is none, the app says so. There are no price targets.

## Top Traders

`backend/engine/traders.ts` judges each wallet on this one token. "Can follow" requires a realized profit, at least 5% return on $250 or more bought,
at least 4 trades, and at least 25% of the purchases still held. Bots, tagged snipers or insiders, and losing wallets get "Do not follow".
Everything else is "Not enough proof". If the token is rated AVOID or SELL, nobody is recommended. A wallet's results on other tokens are not checked.

## What the AI does

With a key configured, up to two tokens per scan and every manual analysis are explained by the AI. It receives market data, headlines and the
engine's decision as JSON, never keys or portfolio data. Its answer is checked before use:

- sentences with prices or percentages that were not in the data are removed
- promises such as "guaranteed profit" cause the answer to be rejected
- it may turn BUY into HOLD; it can never make a recommendation more optimistic

If a provider fails, the next free one is tried, then the built-in engine writes the explanation.

The thresholds are reasoned defaults. They have not been backtested, so use paper trading before drawing conclusions.

## Live Chart

`backend/engine/chartSignal.ts` reads the candles of one timeframe (1m to 4h) on their own: EMA 9/21 and their crosses, MACD(12,26,9),
RSI 14, volume on green vs red candles, the 10-candle move and Bollinger bands. A score of +3 or more is BUY, -3 or less is SELL, else HOLD.

BUY is blocked (HOLD) with fewer than 40 candles, stale candles, an overbought or over-extended chart, no full safety analysis yet,
or an Extreme risk rating. A full analysis that says AVOID turns the chart signal into AVOID. SELL means "if you hold it".

The AI (`backend/ai/chartAnalyst.ts`) receives the last 30 candles, the indicators and the rule decision. It explains them and may turn
BUY into HOLD, never the other way. The same figure checks as for the full analysis apply. Without an AI key the built-in text is used.
Candles refresh every 30 s (1m) or 60 s from GeckoTerminal; the price ticks from DEX Screener every 8 s in between.
