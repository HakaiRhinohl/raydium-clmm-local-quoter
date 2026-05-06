import { Connection } from "@solana/web3.js";
import {
  PoolUtils,
  Raydium,
  type ApiV3Token
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import { fromBaseUnits, formatDecimal, toBaseUnits } from "./amounts.js";
import type {
  BaseInQuoteArgs,
  BaseInUiQuoteArgs,
  CreateRaydiumClmmQuoteProviderArgs,
  RaydiumClmmPoolSnapshot,
  RaydiumClmmQuote,
  RaydiumClmmQuoteProvider,
  RaydiumClmmUiQuote
} from "./types.js";

export type {
  BaseInQuoteArgs,
  BaseInUiQuoteArgs,
  CreateRaydiumClmmQuoteProviderArgs,
  RaydiumClmmPoolSnapshot,
  RaydiumClmmQuote,
  RaydiumClmmQuoteProvider,
  RaydiumClmmUiQuote
} from "./types.js";
export { fromBaseUnits, formatDecimal, toBaseUnits } from "./amounts.js";

export async function createRaydiumClmmQuoteProvider(
  args: CreateRaydiumClmmQuoteProviderArgs
): Promise<RaydiumClmmQuoteProvider> {
  if (args.poolIds.length === 0) {
    throw new Error("At least one Raydium CLMM pool id is required");
  }

  const connection = args.connection ?? new Connection(requiredRpcUrl(args.solanaRpcUrl), "confirmed");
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

  const provider: RaydiumClmmQuoteProvider = {
    connection,
    raydium,
    poolSnapshots,
    getMintDecimals: (mint) => getMintInfo(poolSnapshots, mint).decimals,
    fetchBaseInQuote: async (quoteArgs) =>
      quoteFromSnapshots({
        raydium,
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
  const quote = await args.provider.fetchBaseInQuote({
    inputMint: args.inputMint,
    outputMint: args.outputMint,
    amount: toBaseUnits(args.amountUi, inputDecimals),
    slippageBps: args.slippageBps
  });

  return {
    ...quote,
    inAmountUi: formatDecimal(fromBaseUnits(quote.inAmount, quote.inputDecimals)),
    outAmountUi: formatDecimal(fromBaseUnits(quote.outAmount, quote.outputDecimals)),
    minOutAmountUi: formatDecimal(fromBaseUnits(quote.minOutAmount, quote.outputDecimals))
  };
}

async function quoteFromSnapshots(args: {
  raydium: Raydium;
  poolSnapshots: RaydiumClmmPoolSnapshot[];
  inputMint: string;
  outputMint: string;
  amount: bigint;
  slippageBps: number;
}): Promise<RaydiumClmmQuote> {
  const amountIn = new BN(args.amount.toString());
  const slippage = args.slippageBps / 10_000;
  const epochInfo = await args.raydium.fetchEpochInfo();
  const quotes: RaydiumClmmQuote[] = [];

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
        epochInfo,
        catchLiquidityInsufficient: true
      });

      if (!result.allTrade) continue;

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
      throw new Error(`Raydium SDK local quote failed for ${poolInfo.id}: ${errorMessage(error)}`);
    }
  }

  const best = quotes.sort((left, right) => {
    if (left.outAmount === right.outAmount) return 0;
    return left.outAmount > right.outAmount ? -1 : 1;
  })[0];

  if (!best) {
    throw new Error(
      `Raydium SDK local quote unavailable for ${args.inputMint} -> ${args.outputMint}; no configured CLMM pool could fill ${args.amount.toString()} raw units`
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
