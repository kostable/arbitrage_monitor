import { Raydium } from '@raydium-io/raydium-sdk-v2';
import type { Logger } from './logger.js';

export const CPMM_PROGRAM_ID = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
export const AMM_V4_PROGRAM_ID = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';

export type PoolKind = 'cpmm' | 'ammv4';

const KIND_BY_PROGRAM: Record<string, PoolKind> = {
  [CPMM_PROGRAM_ID]: 'cpmm',
  [AMM_V4_PROGRAM_ID]: 'ammv4',
};

export interface Pool {
  id: string;
  kind: PoolKind;
  programId: string;
  mintA: { address: string; decimals: number };
  mintB: { address: string; decimals: number };
  feeRate: number; // 0.0025 = 0.25%
}

/**
 * Discover all Raydium constant-product pools (CPMM + AMM v4) for the given
 * mint pair via Raydium's public API. The API normalizes mint order, so
 * passing (A,B) and (B,A) returns the same set.
 *
 * CLMM (concentrated) pools are intentionally excluded — they use different
 * math and aren't compatible with the cpmmOut(...) round-trip simulator.
 */
export async function discoverPools(
  raydium: Raydium,
  mintA: string,
  mintB: string,
  log: Logger,
): Promise<Pool[]> {
  const all: any[] = [];
  let page = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const res: any = await raydium.api.fetchPoolByMints({
      mint1: mintA,
      mint2: mintB,
      page,
    });
    const data = res?.data ?? [];
    all.push(...data);
    log.debug({ page, count: data.length }, 'fetched pool page');
    if (!res?.hasNextPage || data.length === 0) break;
    page++;
    if (page > 20) break; // safety
  }

  const pools = all
    .filter((p) => KIND_BY_PROGRAM[p.programId] !== undefined)
    .map<Pool>((p) => ({
      id: p.id,
      kind: KIND_BY_PROGRAM[p.programId]!,
      programId: p.programId,
      mintA: { address: p.mintA.address, decimals: p.mintA.decimals },
      mintB: { address: p.mintB.address, decimals: p.mintB.decimals },
      feeRate: typeof p.feeRate === 'number' ? p.feeRate : 0.0025,
    }));

  const cpmmCount = pools.filter((p) => p.kind === 'cpmm').length;
  const ammv4Count = pools.filter((p) => p.kind === 'ammv4').length;

  log.info(
    { total: all.length, cpmm: cpmmCount, ammv4: ammv4Count, mintA, mintB },
    'pool discovery complete',
  );
  for (const p of pools) {
    log.info({ pool: p.id, kind: p.kind, fee: p.feeRate }, 'discovered pool');
  }
  return pools;
}
