import { Raydium } from '@raydium-io/raydium-sdk-v2';
import Decimal from 'decimal.js';
import type { Pool, PoolKind } from './pools.js';

export interface PoolSnapshot {
  poolId: string;
  kind: PoolKind;
  reserveA: Decimal; // human units of pool.mintA
  reserveB: Decimal; // human units of pool.mintB
  feeRate: Decimal;  // e.g. 0.0025
  // Spot price expressed as: how much B you'd get for 1 A, ignoring fees.
  spotBperA: Decimal;
  // Aligned reserves in the user's requested orientation (mintA passed on CLI).
  alignedReserveUserA: Decimal;
  alignedReserveUserB: Decimal;
  alignedSpotUserBperUserA: Decimal;
}

/**
 * Fetch on-chain reserves for the given pools (CPMM + AMM v4) and compute
 * spot prices. Dispatches by pool.kind to the right SDK namespace.
 *
 *   - cpmm:  raydium.cpmm.getRpcPoolInfos(ids)
 *   - ammv4: raydium.liquidity.getRpcPoolInfos(ids)   // aggregates vault + OpenBook open orders
 *
 * Both SDK helpers return per-pool objects with `baseReserve` / `quoteReserve`
 * as BN in raw token units, so the post-processing is identical.
 *
 * `userMintA` is the mint the user passed first on the CLI. Pools may store
 * the same pair in either order; we normalize so all output prices are in
 * "userB per userA".
 */
export async function fetchPoolSnapshots(
  raydium: Raydium,
  pools: Pool[],
  userMintA: string,
): Promise<PoolSnapshot[]> {
  if (pools.length === 0) return [];

  const cpmmIds = pools.filter((p) => p.kind === 'cpmm').map((p) => p.id);
  const ammv4Ids = pools.filter((p) => p.kind === 'ammv4').map((p) => p.id);

  const [cpmmData, ammv4Data] = await Promise.all([
    cpmmIds.length > 0
      ? ((raydium as any).cpmm.getRpcPoolInfos(cpmmIds) as Promise<Record<string, any>>)
      : Promise.resolve({}),
    ammv4Ids.length > 0
      ? ((raydium as any).liquidity.getRpcPoolInfos(ammv4Ids) as Promise<Record<string, any>>)
      : Promise.resolve({}),
  ]);

  return pools.map((p) => {
    const info = p.kind === 'cpmm' ? cpmmData[p.id] : ammv4Data[p.id];
    if (!info) {
      throw new Error(`no rpc data for pool ${p.id} (${p.kind})`);
    }

    // Both CPMM and AMM v4 expose baseReserve/quoteReserve as BN.
    // For AMM v4, the SDK helper aggregates vault token accounts + OpenBook
    // open-orders state into a single effective reserve.
    const baseRaw = new Decimal(info.baseReserve.toString());
    const quoteRaw = new Decimal(info.quoteReserve.toString());

    const reserveA = baseRaw.div(new Decimal(10).pow(p.mintA.decimals));
    const reserveB = quoteRaw.div(new Decimal(10).pow(p.mintB.decimals));
    const spotBperA = reserveA.gt(0) ? reserveB.div(reserveA) : new Decimal(0);

    const flipped = p.mintA.address !== userMintA;
    const alignedReserveUserA = flipped ? reserveB : reserveA;
    const alignedReserveUserB = flipped ? reserveA : reserveB;
    const alignedSpot = alignedReserveUserA.gt(0)
      ? alignedReserveUserB.div(alignedReserveUserA)
      : new Decimal(0);

    return {
      poolId: p.id,
      kind: p.kind,
      reserveA,
      reserveB,
      feeRate: new Decimal(p.feeRate),
      spotBperA,
      alignedReserveUserA,
      alignedReserveUserB,
      alignedSpotUserBperUserA: alignedSpot,
    };
  });
}
