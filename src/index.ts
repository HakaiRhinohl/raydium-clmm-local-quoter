import { Connection, type EpochInfo } from "@solana/web3.js";
import {
  PoolUtils,
  Raydium,
  type ApiV3Token
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import { fromBaseUnits, formatDecimal, toBaseUnits } from "./amounts.js";
import { createEpochTracker } from "./epoch.js";
import { activeUiMultiplier, fetchScaledUiConfigs, TOKEN_2022_PROGRAM_ID } from "./mint-scaling.js";
import type {
  BaseInQuoteArgs,
  BaseInUiQuoteArgs,
  CreateRaydiumClmmQuoteProviderArgs,
  RaydiumClmmPoolSnapshot,
  RaydiumClmmQuote,
  RaydiumClmmQuoteProvider,
  RaydiumClmmUiQuote,
  SkippedPool
} from "./types.js";

export type {
  BaseInQuoteArgs,
  BaseInUiQuoteArgs,
  CreateRaydiumClmmQuoteProviderArgs,
  RaydiumClmmPoolSnapshot,
  RaydiumClmmQuote,
  RaydiumClmmQuoteProvider,
  RaydiumClmmUiQuote,
  SkippedPool
} from "./types.js";
export { fromBaseUnits, formatDecimal, toBaseUnits } from "./amounts.js";
export { createLiveRaydiumClmmQuoteProvider, LiveStateError } from "./live/provider.js";
export type {
  CreateLiveProviderArgs,
  LiveEvent,
  LiveQuoteInfo,
  LiveQuoteOptions,
  LiveRaydiumClmmQuoteProvider,
  LiveStatus
} from "./live/provider.js";

export async function createRaydiumClmmQuoteProvider(
  args: CreateRaydiumClmmQuoteProviderArgs
): Promise<RaydiumClmmQuoteProvider> {
  if (args.poolIds.length === 0) {
    throw new Error("At least one Raydium CLMM pool id is required");
  }

  const connection =
    args.connection ?? new Connection(requiredRpcUrl(args.solanaRpcUrl), { commitment: "confirmed", httpHeaders: args.rpcHeaders });
  const raydium = await Raydium.load({
    connection,
    owner: args.owner,
    cluster: "mainnet",
    disableFeatureCheck: true,
    disableLoadToken: true,
    blockhashCommitment: "confirmed",
    apiRequestInterval: -1
  });

  const poolSnapshots = await Promise.all(
    args.poolIds.map(async (poolId) => {
      try {
        return await raydium.clmm.getPoolInfoFromRpc(poolId);
      } catch (error) {
        throw new Error(`Raydium SDK RPC pool fetch failed for ${poolId}: ${errorMessage(error)}`);
      }
    })
  );

  const scaledUiConfigs = await fetchScaledUiConfigs(connection, token2022Mints(poolSnapshots));
  const epochTracker = await createEpochTracker({
    fetchEpochInfo: () => connection.getEpochInfo(),
    onRefreshError: args.onEpochRefreshError
  });

  const provider: RaydiumClmmQuoteProvider = {
    connection,
    raydium,
    poolSnapshots,
    getMintDecimals: (mint) => getMintInfo(poolSnapshots, mint).decimals,
    getUiMultiplier: (mint) => {
      getMintInfo(poolSnapshots, mint);
      return activeUiMultiplier(scaledUiConfigs.get(mint), Date.now());
    },
    fetchBaseInQuote: async (quoteArgs) =>
      quoteFromSnapshots({
        epochInfo: epochTracker.current(),
        poolSnapshots,
        ...quoteArgs,
        slippageBps: quoteArgs.slippageBps ?? 50
      }),
    fetchBaseInUiQuote: async (quoteArgs) =>
      quoteUiFromSnapshots({
        provider,
        ...quoteArgs,
        slippageBps: quoteArgs.slippageBps ?? 50
      })
  };

  return provider;
}

export async function fetchRaydiumClmmBaseInQuote(args: CreateRaydiumClmmQuoteProviderArgs & BaseInQuoteArgs): Promise<RaydiumClmmQuote> {
  const provider = await createRaydiumClmmQuoteProvider(args);
  return provider.fetchBaseInQuote(args);
}

export async function fetchRaydiumClmmBaseInUiQuote(
  args: CreateRaydiumClmmQuoteProviderArgs & BaseInUiQuoteArgs
): Promise<RaydiumClmmUiQuote> {
  const provider = await createRaydiumClmmQuoteProvider(args);
  return provider.fetchBaseInUiQuote(args);
}

async function quoteUiFromSnapshots(args: {
  provider: RaydiumClmmQuoteProvider;
  inputMint: string;
  outputMint: string;
  amountUi: string | number;
  slippageBps: number;
}): Promise<RaydiumClmmUiQuote> {
  const inputDecimals = args.provider.getMintDecimals(args.inputMint);
  const inputUiMultiplier = args.provider.getUiMultiplier(args.inputMint);
  const outputUiMultiplier = args.provider.getUiMultiplier(args.outputMint);
  const quote = await args.provider.fetchBaseInQuote({
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    amount: toBaseUnits(args.amountUi, inputDecimals, inputUiMultiplier),
    slippageBps: args.slippageBps
  });
  const toOutputUi = (raw: bigint) =>
    formatDecimal(fromBaseUnits(raw, quote.outputDecimals, outputUiMultiplier), quote.outputDecimals);

  return {
    ...quote,
    inAmountUi: formatDecimal(fromBaseUnits(quote.inAmount, quote.inputDecimals, inputUiMultiplier), quote.inputDecimals),
    outAmountUi: toOutputUi(quote.outAmount),
    minOutAmountUi: toOutputUi(quote.minOutAmount),
    inputUiMultiplier,
    outputUiMultiplier
  };
}

async function quoteFromSnapshots(args: {
  epochInfo: EpochInfo;
  poolSnapshots: RaydiumClmmPoolSnapshot[];
  inputMint: string;
  outputMint: string;
  amount: bigint;
  slippageBps: number;
}): Promise<RaydiumClmmQuote> {
  const amountIn = new BN(args.amount.toString());
  const slippage = args.slippageBps / 10_000;
  const quotes: RaydiumClmmQuote[] = [];
  const skippedPools: SkippedPool[] = [];

  for (const snapshot of args.poolSnapshots) {
    const { poolInfo, computePoolInfo, tickData } = snapshot;
    const baseIn = args.inputMint === poolInfo.mintA.address && args.outputMint === poolInfo.mintB.address;
    const quoteIn = args.inputMint === poolInfo.mintB.address && args.outputMint === poolInfo.mintA.address;
    if (!baseIn && !quoteIn) continue;

    try {
      const tokenOut = baseIn ? poolInfo.mintB : poolInfo.mintA;
      const result = PoolUtils.computeAmountOutFormat({
        poolInfo: computePoolInfo,
        tickArrayCache: tickData[poolInfo.id],
        amountIn,
        tokenOut,
        slippage,
        epochInfo: args.epochInfo,
        catchLiquidityInsufficient: true
      });

      if (!result.allTrade) {
        skippedPools.push({ poolId: poolInfo.id, reason: "partial fill: not enough liquidity in loaded tick arrays" });
        continue;
      }

      const inputToken = baseIn ? poolInfo.mintA : poolInfo.mintB;
      const outputToken = baseIn ? poolInfo.mintB : poolInfo.mintA;
      const feeRate = normalizeFeeRate(poolInfo.feeRate);
      const priceImpactPct = Number(result.priceImpact.toFixed(8));
      const remainingAccounts = result.remainingAccounts.map((account) => account.toBase58());

      quotes.push({
        inputMint: args.inputMint,
        outputMint: args.outputMint,
        inputDecimals: inputToken.decimals,
        outputDecimals: outputToken.decimals,
        inAmount: args.amount,
        outAmount: BigInt(result.amountOut.amount.raw.toString()),
        minOutAmount: BigInt(result.minAmountOut.amount.raw.toString()),
        poolId: poolInfo.id,
        poolType: "CLMM",
        feeRate,
        priceImpactPct,
        remainingAccounts,
        skippedPools,
        raw: {
          source: "raydium-sdk-v2-local-clmm",
          poolId: poolInfo.id,
          poolType: "CLMM",
          feeRate,
          priceImpactPct,
          inputMint: args.inputMint,
          outputMint: args.outputMint,
          inputDecimals: inputToken.decimals,
          outputDecimals: outputToken.decimals,
          inputAmount: args.amount.toString(),
          outputAmount: result.amountOut.amount.raw.toString(),
          otherAmountThreshold: result.minAmountOut.amount.raw.toString(),
          remainingAccounts
        }
      });
    } catch (error) {
      // One pool failing must not hide a quote another pool can fill; the caller sees it in skippedPools.
      skippedPools.push({ poolId: poolInfo.id, reason: errorMessage(error) });
    }
  }

  const best = quotes.sort((left, right) => {
    if (left.outAmount === right.outAmount) return 0;
    return left.outAmount > right.outAmount ? -1 : 1;
  })[0];

  if (!best) {
    const reasons = skippedPools.map((pool) => `${pool.poolId}: ${pool.reason}`).join("; ");
    throw new Error(
      `Raydium SDK local quote unavailable for ${args.inputMint} -> ${args.outputMint}; no configured CLMM pool could fill ${args.amount.toString()} raw units${reasons ? ` (${reasons})` : ""}`
    );
  }

  return best;
}

function getMintInfo(poolSnapshots: RaydiumClmmPoolSnapshot[], mint: string): ApiV3Token {
  for (const snapshot of poolSnapshots) {
    if (snapshot.poolInfo.mintA.address === mint) return snapshot.poolInfo.mintA;
    if (snapshot.poolInfo.mintB.address === mint) return snapshot.poolInfo.mintB;
  }

  throw new Error(`Mint ${mint} is not present in the configured Raydium CLMM pools`);
}

function token2022Mints(poolSnapshots: RaydiumClmmPoolSnapshot[]): string[] {
  const mints = poolSnapshots.flatMap(({ poolInfo }) => [poolInfo.mintA, poolInfo.mintB]);
  return [...new Set(mints.filter((mint) => mint.programId === TOKEN_2022_PROGRAM_ID).map((mint) => mint.address))];
}

function requiredRpcUrl(value: string | undefined): string {
  if (!value) throw new Error("SOLANA_RPC_URL is required");
  return value;
}

function normalizeFeeRate(feeRate: number): number {
  return feeRate > 1 ? feeRate / 1_000_000 : feeRate;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
