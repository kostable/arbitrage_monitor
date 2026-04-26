import { Connection } from '@solana/web3.js';
import { Raydium } from '@raydium-io/raydium-sdk-v2';
import Decimal from 'decimal.js';
import { loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { discoverPools, type Pool } from './pools.js';
import { fetchPoolSnapshots } from './pricing.js';
import { findOpportunities } from './arbitrage.js';

async function main() {
  const cfg = loadConfig(process.argv);
  const log = createLogger(cfg.logLevel);

  log.info(
    {
      mintA: cfg.mintA,
      mintB: cfg.mintB,
      pollIntervalMs: cfg.pollIntervalMs,
      tradeSizeBaseUnitsA: cfg.tradeSizeBaseUnitsA.toString(),
      minProfitBps: cfg.minProfitBps,
      minProfitBaseUnitsA: cfg.minProfitBaseUnitsA.toString(),
    },
    'starting raydium cpmm arb monitor',
  );

  const connection = new Connection(cfg.rpcUrl, 'confirmed');
  const raydium = await Raydium.load({ connection, disableLoadToken: true });

  let pools: Pool[] = await discoverPools(raydium, cfg.mintA, cfg.mintB, log);

  if (pools.length < 2) {
    log.warn(
      { count: pools.length },
      'fewer than 2 constant-product pools — no intra-raydium arb possible',
    );
    return;
  }

  if (cfg.minDepthUserA > 0) {
    log.info({ minDepthUserA: cfg.minDepthUserA }, 'applying depth filter');
    const initial = await fetchPoolSnapshots(raydium, pools, cfg.mintA);
    const keptIds = new Set(
      initial
        .filter((s) => s.alignedReserveUserA.gte(cfg.minDepthUserA))
        .map((s) => s.poolId),
    );
    for (const s of initial) {
      const kept = keptIds.has(s.poolId);
      log.info(
        {
          pool: s.poolId,
          kind: s.kind,
          reserveUserA: s.alignedReserveUserA.toFixed(6),
          reserveUserB: s.alignedReserveUserB.toFixed(6),
          kept,
        },
        kept ? 'pool retained' : 'pool dropped (below depth threshold)',
      );
    }
    pools = pools.filter((p) => keptIds.has(p.id));
    if (pools.length < 2) {
      log.warn(
        { count: pools.length },
        'fewer than 2 pools after depth filter — no arb possible',
      );
      return;
    }
  }

  const decimalsA = pools.find((p) => p.mintA.address === cfg.mintA)?.mintA.decimals
    ?? pools.find((p) => p.mintB.address === cfg.mintA)?.mintB.decimals
    ?? 9;

  const minProfit = new Decimal(cfg.minProfitBaseUnitsA.toString()).div(
    new Decimal(10).pow(decimalsA),
  );

  let stop = false;
  process.on('SIGINT', () => {
    log.info('SIGINT received, shutting down');
    stop = true;
  });

  while (!stop) {
    const tickStart = Date.now();
    try {
      const snaps = await fetchPoolSnapshots(raydium, pools, cfg.mintA);

      for (const s of snaps) {
        log.debug(
          {
            pool: s.poolId,
            kind: s.kind,
            fee: s.feeRate.toString(),
            feeBps: s.feeRate.mul(10000).toFixed(2),
            spot: s.alignedSpotUserBperUserA.toString(),
            rA: s.alignedReserveUserA.toString(),
            rB: s.alignedReserveUserB.toString(),
          },
          'price update',
        );
      }

      const opps = findOpportunities(
        snaps,
        cfg.tradeSizeBaseUnitsA,
        decimalsA,
        cfg.networkFeeLamports,
        cfg.mintA,
      );

      const profitable = opps.filter(
        (o) =>
          o.profitUserA.gt(minProfit) &&
          o.profitBps.gte(cfg.minProfitBps),
      );

      // Tick summary is the diagnostic heartbeat — gated only on MIN_PROFIT_BPS.
      // Lower MIN_PROFIT_BPS (e.g. -1000) to keep it firing during efficient
      // markets so you can watch dispersion. The strict ARB OPPORTUNITY logs
      // below still require both thresholds (bps AND absolute).
      if (snaps.length >= 2) {
        const best = opps[0];
        const passesGate =
          best !== undefined && best.profitBps.gte(cfg.minProfitBps);

        if (passesGate) {
          const spots = snaps.map((s) => s.alignedSpotUserBperUserA);
          const maxSpot = spots.reduce((a, b) => (a.gt(b) ? a : b));
          const minSpot = spots.reduce((a, b) => (a.lt(b) ? a : b));
          const grossSpreadBps = minSpot.gt(0)
            ? maxSpot.sub(minSpot).div(minSpot).mul(10000)
            : new Decimal(0);

          log.info(
            {
              pools: snaps.length,
              grossSpreadBps: grossSpreadBps.toFixed(2),
              bestNetBps: best.profitBps.toFixed(2),
              bestProfitA: best.profitUserA.toFixed(8),
              profitable: profitable.length,
            },
            'tick summary',
          );

          const pairSpreadBps = best.buySpot.gt(0)
            ? best.sellSpot.sub(best.buySpot).div(best.buySpot).mul(10000)
            : new Decimal(0);

          log.debug(
            {
              pairSpreadBps: pairSpreadBps.toFixed(2),
              sellPool: best.sellPool,
              sellFeeBps: best.sellFee.mul(10000).toFixed(2),
              buyPool: best.buyPool,
              buyFeeBps: best.buyFee.mul(10000).toFixed(2),
              totalFeeBps: best.sellFee.add(best.buyFee).mul(10000).toFixed(2),
              sellSpotBperA: best.sellSpot.toFixed(10),
              buySpotBperA: best.buySpot.toFixed(10),
              leg1: `${best.tradeSizeUserA.toFixed(6)} A → sellPool → ${best.intermediateUserB.toFixed(8)} B`,
              leg2: `${best.intermediateUserB.toFixed(8)} B → buyPool → ${best.finalUserA.toFixed(8)} A`,
              netProfitA: best.profitUserA.toFixed(8),
              netProfitBps: best.profitBps.toFixed(2),
            },
            'best opp breakdown',
          );
        }
      }

      if (profitable.length === 0) {
        log.debug({ tested: opps.length }, 'no opportunities above threshold');
      } else {
        for (const o of profitable) {
          log.info(
            {
              buyPool: o.buyPool,
              sellPool: o.sellPool,
              tradeSize: o.tradeSizeUserA.toFixed(6),
              profitA: o.profitUserA.toFixed(8),
              profitBps: o.profitBps.toFixed(2),
              buySpot: o.buySpot.toFixed(8),
              sellSpot: o.sellSpot.toFixed(8),
            },
            'ARB OPPORTUNITY',
          );
        }
      }
    } catch (err) {
      log.error({ err: (err as Error).message }, 'tick failed');
    }

    const elapsed = Date.now() - tickStart;
    const sleep = Math.max(0, cfg.pollIntervalMs - elapsed);
    await new Promise((r) => setTimeout(r, sleep));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
