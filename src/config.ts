import 'dotenv/config';

export interface Config {
  rpcUrl: string;
  pollIntervalMs: number;
  minProfitBaseUnitsA: bigint;
  minProfitBps: number;
  tradeSizeBaseUnitsA: bigint;
  networkFeeLamports: bigint;
  minDepthUserA: number; // 0 = no filter; in human units of mintA
  logLevel: string;
  mintA: string;
  mintB: string;
}

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = 'true';
    }
  }
  return flags;
}

export function loadConfig(argv: string[]): Config {
  const rest = argv.slice(2);
  const positional = rest.filter((a) => !a.startsWith('--'));
  const flags = parseFlags(rest);
  const [mintA, mintB] = positional;
  if (!mintA || !mintB) {
    process.stderr.write(
      'Usage: arb-monitor <mintA> <mintB> [--min-depth-a <N>] [--trade-size-a <baseUnits>]\n',
    );
    process.exit(1);
  }

  const num = (key: string, def: string) => Number(process.env[key] ?? def);
  const big = (key: string, def: string) => BigInt(process.env[key] ?? def);

  const minDepthFlag = flags['min-depth-a'];
  const minDepthUserA =
    minDepthFlag !== undefined ? Number(minDepthFlag) : num('MIN_POOL_DEPTH_USER_A', '0');

  const tradeSizeFlag = flags['trade-size-a'];
  const tradeSizeBaseUnitsA =
    tradeSizeFlag !== undefined ? BigInt(tradeSizeFlag) : big('TRADE_SIZE_BASE_UNITS_A', '1000000');

  return {
    rpcUrl: process.env.SOLANA_RPC_URL ?? 'https://api.mainnet-beta.solana.com',
    pollIntervalMs: num('POLL_INTERVAL_MS', '5000'),
    minProfitBaseUnitsA: big('MIN_PROFIT_BASE_UNITS_A', '0'),
    minProfitBps: num('MIN_PROFIT_BPS', '0'),
    tradeSizeBaseUnitsA,
    networkFeeLamports: big('NETWORK_FEE_LAMPORTS', '20000'),
    minDepthUserA,
    logLevel: process.env.LOG_LEVEL ?? 'info',
    mintA,
    mintB,
  };
}
