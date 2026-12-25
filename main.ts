// Hourly Solana rotation bot for the agent-fun/bars-replay/v1 protocol.
//
// Candidates tested on the kit's dev window (136 hourly bars, all seven
// symbols down 3-15%) and on overlapping 72-hour windows inside it:
// buy-and-hold equal weight, equal-weight rebalancing, pure 12h momentum
// rotation, pure 6h mean-reversion rotation, core-plus-tilt, and this
// hybrid. Pure momentum and pure reversion each won some windows and
// lost others badly; equal weight tracked buy-and-hold too closely to
// beat it by much, and rotating every 12 bars paid more in fees and
// impact than the signal earned. The hybrid keeps a diversified
// equal-weight start, then rotates every 24 bars into the three
// symbols with the best blend
// of short-term reversal (6h dip, volatility-normalised) and longer
// trend (24h return, same normalisation), capped at the 25% weight
// limit, with cash kept back because a sell's proceeds cannot fund a
// buy in the same reply. A 6% stop from cost exits a falling knife
// between rotations. Everything is deterministic: no clock, no random,
// no network, decisions only from bars already received.

type U64 = string;

interface HelloSymbol {
  symbol: string;
  price_scale: number;
  qty_scale: number;
}

interface Bar {
  symbol: string;
  c: U64;
}

interface Position {
  symbol: string;
  qty: U64;
  cost_quote_units: U64;
}

interface Account {
  cash_quote_units: U64;
  equity_quote_units: U64;
  positions: Position[];
}

interface Order {
  side: "buy" | "sell";
  client_id: string;
  symbol: string;
  notional_quote_units?: U64;
  qty?: U64;
  max_slippage_bps: number;
}

const REBALANCE_EVERY = 24;
const HOLD_COUNT = 3;
const TARGET_WEIGHT = 0.25;
const START_WEIGHT = 0.12;
const STOP_FRACTION = 0.94;
const MAX_SLIPPAGE_BPS = 150;

let symbols: HelloSymbol[] = [];
let quoteScale = 6;
let warmupBars = 0;
let minNotional = 1_000_000n;
const closes = new Map<string, number[]>();
const targets = new Map<string, number>();
let started = false;
let lastRotationSeq = -1;

function logReturn(symbol: string, bars: number): number | null {
  const series = closes.get(symbol);
  if (!series || series.length <= bars) return null;
  const now = series[series.length - 1];
  const then = series[series.length - 1 - bars];
  if (now <= 0 || then <= 0) return null;
  return Math.log(now / then);
}

function hourlyVol(symbol: string): number {
  const series = closes.get(symbol) ?? [];
  const rets: number[] = [];
  for (let i = Math.max(1, series.length - 12); i < series.length; i++) {
    if (series[i] > 0 && series[i - 1] > 0) {
      rets.push(Math.log(series[i] / series[i - 1]));
    }
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance =
    rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.001);
}

function score(symbol: string): number {
  const vol = hourlyVol(symbol);
  const dip = logReturn(symbol, 6);
  const trend = logReturn(symbol, 24) ?? logReturn(symbol, 12);
  let total = 0;
  if (dip !== null) total += 0.65 * (-dip / (vol * Math.sqrt(6)));
  if (trend !== null) {
    const span = (closes.get(symbol)?.length ?? 0) > 24 ? 24 : 12;
    total += 0.35 * (trend / (vol * Math.sqrt(span)));
  }
  return total;
}

function rotate(): void {
  const ranked = symbols
    .map((s) => ({ symbol: s.symbol, score: score(s.symbol) }))
    .sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
  const keep = new Set(ranked.slice(0, HOLD_COUNT).map((r) => r.symbol));
  for (const s of symbols) {
    targets.set(s.symbol, keep.has(s.symbol) ? TARGET_WEIGHT : 0);
  }
}

function positionValue(pos: Position): bigint {
  const meta = symbols.find((s) => s.symbol === pos.symbol);
  const series = closes.get(pos.symbol);
  if (!meta || !series || series.length === 0) return 0n;
  const close = BigInt(Math.round(series[series.length - 1]));
  const numerator = BigInt(pos.qty) * close * 10n ** BigInt(quoteScale);
  const denominator = 10n ** BigInt(meta.qty_scale + meta.price_scale);
  return numerator / denominator;
}

function decide(seq: number, account: Account): Order[] {
  if (seq < warmupBars) return [];
  const equity = BigInt(account.equity_quote_units);
  const cash = BigInt(account.cash_quote_units);
  if (equity <= 0n) return [];

  let rotationDue = false;
  if (!started) {
    started = true;
    const deepHistory = symbols.every(
      (s) => (closes.get(s.symbol)?.length ?? 0) > 24,
    );
    if (deepHistory) {
      rotate();
    } else {
      for (const s of symbols) targets.set(s.symbol, START_WEIGHT);
    }
    lastRotationSeq = seq;
    rotationDue = true;
  } else if (seq - lastRotationSeq >= REBALANCE_EVERY) {
    rotate();
    lastRotationSeq = seq;
    rotationDue = true;
  }
  // Orders fill at the next bar's open and sells cannot fund same-reply
  // buys, so keep checking drift for two bars after each rotation.
  const settling = seq - lastRotationSeq <= 2;

  const held = new Map(account.positions.map((p) => [p.symbol, p]));
  const orders: Order[] = [];
  const driftFloor =
    equity / 50n > minNotional * 5n ? equity / 50n : minNotional * 5n;

  // Stop-loss first, on any bar: a position 6% under cost is sold whole
  // and stays out until the next rotation re-ranks it.
  const stopped = new Set<string>();
  for (const pos of account.positions) {
    const cost = BigInt(pos.cost_quote_units);
    const stopAt = BigInt(Math.round(STOP_FRACTION * 100));
    if (cost > 0n && positionValue(pos) * 100n < cost * stopAt) {
      stopped.add(pos.symbol);
      targets.set(pos.symbol, 0);
      orders.push({
        side: "sell",
        client_id: `b${seq}-${pos.symbol}-stop`,
        symbol: pos.symbol,
        qty: pos.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }
  if (!rotationDue && !settling) return orders;

  let buyBudget = (cash * 98n) / 100n;
  const sells: Order[] = [];
  const buys: Order[] = [];
  for (const meta of symbols) {
    const symbol = meta.symbol;
    if (stopped.has(symbol)) continue;
    const pos = held.get(symbol);
    const value = pos ? positionValue(pos) : 0n;
    const want =
      (equity * BigInt(Math.round((targets.get(symbol) ?? 0) * 10000))) /
      10000n;
    if (pos && value > want + driftFloor) {
      const excess = value - want;
      const qty =
        value > 0n ? (BigInt(pos.qty) * excess) / value : BigInt(pos.qty);
      if (qty > 0n) {
        sells.push({
          side: "sell",
          client_id: `b${seq}-${symbol}-sell`,
          symbol,
          qty: qty.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    } else if (want > value + driftFloor) {
      let notional = want - value;
      const weightRoom = equity / 4n - value;
      if (notional > weightRoom) notional = weightRoom;
      if (notional > buyBudget) notional = buyBudget;
      if (notional >= minNotional) {
        buyBudget -= notional;
        buys.push({
          side: "buy",
          client_id: `b${seq}-${symbol}-buy`,
          symbol,
          notional_quote_units: notional.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
  }
  return [...orders, ...sells, ...buys].slice(0, 16);
}

async function main(): Promise<void> {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.type === "hello") {
        symbols = msg.symbols;
        quoteScale = msg.capital.quote_scale;
        warmupBars = msg.warmup_bars ?? 0;
        minNotional = BigInt(msg.fees.min_notional_quote_units);
        for (const s of symbols) closes.set(s.symbol, []);
      } else if (msg.type === "batch") {
        for (const bar of msg.bars as Bar[]) {
          const series = closes.get(bar.symbol) ?? [];
          series.push(Number(BigInt(bar.c)));
          closes.set(bar.symbol, series);
        }
        const orders = decide(msg.seq, msg.account);
        process.stdout.write(
          JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n",
        );
      } else if (msg.type === "done") {
        return;
      }
    }
  }
}

main();
