# Raydium Constant-Product Arbitrage Monitor

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/kostable/arbitrage_monitor)

Real-time arbitrage detector for Raydium's constant-product pools on Solana. Given two token mints, it discovers every CPMM and AMM v4 pool that trades the pair, polls each pool's on-chain reserves on an interval, and simulates a round-trip swap across every pool combination to surface net-profitable opportunities.

This is a **monitor**, not an executor. It signals; you decide whether to trade.

## Try it in your browser

Click the **Open in GitHub Codespaces** badge above. Codespaces provisions a Node 20 environment, runs `npm install`, and creates a `.env` from `.env.example` automatically. Once the terminal is ready:

```bash
npm start -- EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v \
             So11111111111111111111111111111111111111112
```

Public Solana RPC is rate-limited; for any serious run, drop a Helius/QuickNode/Triton URL into `SOLANA_RPC_URL`.

## What it does

1. **Pool discovery** — queries Raydium's API and filters by program ID. Two pool kinds are kept:
   - **CPMM** (`CPMMoo8L3F4...`) — the newer constant-product program
   - **AMM v4** (`675kPX9MHTjS2zt...`) — the legacy constant-product program (still holds most major-pair liquidity)
   - **CLMM** is intentionally excluded — its concentrated-liquidity math doesn't fit the same simulator.
2. **Real-time pricing** — fetches each pool's reserves via batched RPC every tick.
3. **Net-profit simulation** — runs a full round-trip (`A → sellPool → B → buyPool → A`) through the constant-product formula for each ordered pool pair, including both pool fees and a configurable network fee.
4. **Signaling** — ranks opportunities by net profit and logs anything that crosses your thresholds.

## Install

```bash
npm install
cp .env.example .env
```

Public Solana RPC will rate-limit you fast. Use Helius / QuickNode / Triton for any real run.

## Run

```bash
npm start -- <mintA> <mintB> [--min-depth-a <N>] [--trade-size-a <baseUnits>]
```

Example — USDC / SOL with a 1,000-USDC depth filter:

```bash
npm start -- EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v \
             So11111111111111111111111111111111111111112 \
             --min-depth-a 1000
```

## Configuration

Set in `.env` or via CLI flag (CLI overrides env).

| Env var | CLI flag | Default | Meaning |
|---|---|---|---|
| `SOLANA_RPC_URL` | — | mainnet-beta | RPC endpoint |
| `POLL_INTERVAL_MS` | — | `5000` | Poll cadence |
| `TRADE_SIZE_BASE_UNITS_A` | `--trade-size-a` | `1000000` | Trade size for round-trip simulation, in raw units of `mintA` |
| `MIN_PROFIT_BPS` | — | `0` | Minimum net profit in bps to log a tick summary or opportunity |
| `MIN_PROFIT_BASE_UNITS_A` | — | `0` | Minimum absolute profit in raw units of `mintA` to log a strict `ARB OPPORTUNITY` |
| `MIN_POOL_DEPTH_USER_A` | `--min-depth-a` | `0` | Drop pools whose `mintA` reserves are below this (in human units) |
| `NETWORK_FEE_LAMPORTS` | — | `20000` | Assumed network/priority fee per arb cycle (deducted only when `mintA` is SOL) |
| `LOG_LEVEL` | — | `info` | `trace` / `debug` / `info` / `warn` / `error` |

## Output

### Discovery (always)

```
INFO: pool discovery complete  total: 47, cpmm: 11, ammv4: 16
INFO: discovered pool          pool: "...", kind: "cpmm",  fee: 0.0025
INFO: discovered pool          pool: "...", kind: "ammv4", fee: 0.0025
```

### Depth filter (when `--min-depth-a > 0`)

```
INFO: pool retained                          pool: "...", kind: "ammv4", reserveUserA: "847.213", kept: true
INFO: pool dropped (below depth threshold)   pool: "...", kind: "cpmm",  reserveUserA: "0.000315", kept: false
```

### Tick summary (gated by `MIN_PROFIT_BPS`)

```
INFO: tick summary
    pools: 11
    grossSpreadBps: "3.20"      ← global max-min spot dispersion
    bestNetBps: "-48.10"        ← best simulated round-trip after fees + slippage
    bestProfitA: "-0.00481234"
    profitable: 0
```

Set `MIN_PROFIT_BPS=-100000` to use this as a continuous diagnostic heartbeat. Set it to `0` (default) to stay silent in efficient markets.

### Strict opportunity log (gated by both thresholds)

```
INFO: ARB OPPORTUNITY
    sellPool: "..."
    buyPool: "..."
    tradeSize: "100.000000"
    profitA: "0.123456"
    profitBps: "12.35"
```

### Debug detail (`LOG_LEVEL=debug`)

Per-pool reserves and fee tier each tick:

```
DEBUG: price update
    pool: "...", kind: "cpmm", fee: "0.0025", feeBps: "25.00"
    spot: "0.005012...", rA: "847.213", rB: "4.247"
```

Best-opportunity breakdown (the legs that produced `bestNetBps`):

```
DEBUG: best opp breakdown
    pairSpreadBps: "12.50"      ← spread for *this* pool pair
    sellPool: "...", sellFeeBps: "25.00"
    buyPool:  "...", buyFeeBps: "50.00"
    totalFeeBps: "75.00"        ← lower bound of |netProfitBps| from fees alone
    sellSpotBperA: "...", buySpotBperA: "..."
    leg1: "100.000000 A → sellPool → 0.49876 B"
    leg2: "0.49876 B → buyPool → 99.18 A"
    netProfitA: "-0.81670896"
    netProfitBps: "-81.67"
```

Reading the breakdown:
- `pairSpreadBps − totalFeeBps ≈ netProfitBps` → both pools are deep, no slippage, fees dominate.
- `pairSpreadBps − totalFeeBps >> netProfitBps` → slippage is dominating; one leg is shallow.

## Architecture

```
monitor/
├── package.json
├── tsconfig.json
├── .env.example
└── src/
    ├── index.ts        — CLI entrypoint + polling loop
    ├── config.ts       — env + flag parsing
    ├── logger.ts       — pino structured logger
    ├── pools.ts        — Raydium API discovery, CPMM + AMM v4 filter
    ├── pricing.ts      — batched on-chain reserve fetch, mintA/B alignment
    ├── arbitrage.ts    — round-trip simulator, opportunity ranking
    └── cpmm-math.ts    — constant-product output formula
```

## Limitations

- **CPMM + AMM v4 only.** CLMM (concentrated liquidity) requires tick-walking math that isn't compatible with the constant-product simulator. Most major-pair liquidity on Raydium today lives on CLMM.
- **Intra-Raydium only.** Cross-DEX (Raydium ↔ Orca ↔ Meteora ↔ pump.fun) is where real cross-venue dispersion lives — out of scope here.
- **Polling, not subscribing.** A 5-second cadence will *see* short-lived opportunities but rarely *capture* them. Real execution needs RPC websocket account subscriptions and Jito bundle submission.
- **Network fee modeled flat.** Priority fees, jitter, and the ~400ms inclusion delay (which makes "live" prices stale on-chain) aren't simulated.
- **No price oracle.** Profit thresholds are denominated in `mintA`, not USD.

## Where to take this next

- Add CLMM support (separate pricing path via `raydium.clmm.getRpcPoolInfos` + tick-aware swap math).
- Add a second DEX (Orca Whirlpools, Meteora DLMM, pump.fun bonding curve).
- Replace polling with `connection.onAccountChange` on each pool's vault accounts.
- Wire a one-click executor through Jupiter (with explicit route pinning) or Jito bundles.

## License

MIT.
