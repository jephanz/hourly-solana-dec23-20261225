# Hourly Solana rotation: dip plus trend

[![make.fun bounty](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/jephanz/hourly-solana-dec23-20261225/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/jephanz/hourly-solana-dec23-20261225/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e)

Built for make.fun's "Hourly Solana Trading Bot Challenge (Dec 23)" bounty:
https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e

A deterministic TypeScript bot for the bars-replay protocol. It starts
equal-weight across all seven symbols at 12% each, then rotates every 24
hourly bars into the three symbols scoring best on a volatility-normalised
blend of 6-hour reversal and 24-hour trend, capped at 25% weight each, with
cash held back for settlement and a 6% stop from cost between rotations.
No clock, no randomness, no network: two runs produce identical orders.

On the kit's dev window (a falling market, every symbol down) grade-local
recorded net PnL -866.89 USDC over 37 trades, max drawdown 9.8%, guardrails
met, regrade reproduced byte for byte. Paper trading only; no real capital.
