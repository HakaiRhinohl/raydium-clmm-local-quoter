import type { Connection, Keypair, PublicKey } from "@solana/web3.js";
import type {
  ApiV3PoolInfoConcentratedItem,
  ClmmKeys,
  ComputeClmmPoolInfo,
  Raydium,
  ReturnTypeFetchMultiplePoolTickArrays
} from "@raydium-io/raydium-sdk-v2";

export type RaydiumClmmPoolSnapshot = {
  poolInfo: ApiV3PoolInfoConcentratedItem;
  poolKeys: ClmmKeys;
  computePoolInfo: ComputeClmmPoolInfo;
  tickData: ReturnTypeFetchMultiplePoolTickArrays;
};

export type RaydiumClmmQuote = {
  inputMint: string;
  outputMint: string;
  inputDecimals: number;
  outputDecimals: number;
  inAmount: bigint;
  outAmount: bigint;
  minOutAmount: bigint;
  poolId: string;
  poolType: "CLMM";
  feeRate: number;
  priceImpactPct: number;
  remainingAccounts: string[];
  raw: unknown;
};

export type RaydiumClmmUiQuote = RaydiumClmmQuote & {
  inAmountUi: string;
  outAmountUi: string;
  minOutAmountUi: string;
};

export type CreateRaydiumClmmQuoteProviderArgs = {
  solanaRpcUrl?: string;
  connection?: Connection;
  owner?: PublicKey | Keypair;
  poolIds: readonly string[];
};

export type BaseInQuoteArgs = {
  inputMint: string;
  outputMint: string;
  amount: bigint;
  slippageBps?: number;
};

export type BaseInUiQuoteArgs = {
  inputMint: string;
  outputMint: string;
  amountUi: string | number;
  slippageBps?: number;
};

export type RaydiumClmmQuoteProvider = {
  connection: Connection;
  raydium: Raydium;
  poolSnapshots: RaydiumClmmPoolSnapshot[];
  fetchBaseInQuote: (args: BaseInQuoteArgs) => Promise<RaydiumClmmQuote>;
  fetchBaseInUiQuote: (args: BaseInUiQuoteArgs) => Promise<RaydiumClmmUiQuote>;
  getMintDecimals: (mint: string) => number;
};
