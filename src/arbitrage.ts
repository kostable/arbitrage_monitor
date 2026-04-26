import Decimal from 'decimal.js';
import { cpmmOut } from './cpmm-math.js';
import type { PoolSnapshot } from './pricing.js';

export interface ArbOpportunity {
  buyPool: string;  // pool used to buy back token A (where A is cheap, B/A low)
  sellPool: string; // pool used to sell token A first    (where A is rich,  B/A high)
  buyFee: Decimal;
  sellFee: Decimal;
  tradeSizeUserA: Decimal;
  intermediateUserB: Decimal;
  finalUserA: Decimal;
  profitUserA: Decimal;
  profitBps: Decimal; // profit / tradeSize, in bps
  buySpot: Decimal;
  sellSpot: Decimal;
}

/**
 * Try every directed pair (sellPool, buyPool) where sellPool's price > buyPool's price.
 * Simulates: tradeSize of userA -> sellPool -> userB -> buyPool -> userA.
 * Returns opportunities sorted by profit (descending).
 *
 * Network fees are applied as a flat deduction on the profit, converted to userA via
 * the buy-leg spot price if a SOL price isn't supplied. For v1 we just deduct lamports
 * directly when userA is SOL (mintA == So11111111111111111111111111111111111111112);
 * otherwise gas is treated as negligible at Solana scale and noted in the report.
 */
export function findOpportunities(
  snapshots: PoolSnapshot[],
  tradeSizeBaseUnitsA: bigint,
  decimalsA: number,
  networkFeeLamports: bigint,
  userMintA: string,
): ArbOpportunity[] {
  const tradeSize = new Decimal(tradeSizeBaseUnitsA.toString()).div(
    new Decimal(10).pow(decimalsA),
  );

  const opps: ArbOpportunity[] = [];
  for (const sell of snapshots) {
    for (const buy of snapshots) {
      if (sell.poolId === buy.poolId) continue;
      // Need sell-side price > buy-side price (in userB per userA) for arb to exist.
      if (!sell.alignedSpotUserBperUserA.gt(buy.alignedSpotUserBperUserA)) continue;

      // Leg 1: userA -> sellPool -> userB
      const interB = cpmmOut(
        tradeSize,
        sell.alignedReserveUserA,
        sell.alignedReserveUserB,
        sell.feeRate,
      );
      if (interB.lte(0)) continue;

      // Leg 2: userB -> buyPool -> userA
      const finalA = cpmmOut(
        interB,
        buy.alignedReserveUserB,
        buy.alignedReserveUserA,
        buy.feeRate,
      );

      let profit = finalA.sub(tradeSize);

      // Deduct network fee if userA is SOL (wrapped or native both use the same mint here).
      if (userMintA === 'So11111111111111111111111111111111111111112') {
        const feeSol = new Decimal(networkFeeLamports.toString()).div(1e9);
        profit = profit.sub(feeSol);
      }

      const profitBps = tradeSize.gt(0)
        ? profit.div(tradeSize).mul(10000)
        : new Decimal(0);

      opps.push({
        sellPool: sell.poolId,
        buyPool: buy.poolId,
        sellFee: sell.feeRate,
        buyFee: buy.feeRate,
        tradeSizeUserA: tradeSize,
        intermediateUserB: interB,
        finalUserA: finalA,
        profitUserA: profit,
        profitBps,
        buySpot: buy.alignedSpotUserBperUserA,
        sellSpot: sell.alignedSpotUserBperUserA,
      });
    }
  }

  return opps.sort((a, b) => b.profitUserA.cmp(a.profitUserA));
}
