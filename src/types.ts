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
  /** Configured pools that hold this pair but could not produce a full quote for this amount. */
  skippedPools: SkippedPool[];
  raw: unknown;
};

export type SkippedPool = {
  poolId: string;
  reason: string;
};

export type RaydiumClmmUiQuote = RaydiumClmmQuote & {
  inAmountUi: string;
  outAmountUi: string;
  minOutAmountUi: string;
  /** Token-2022 scaled-UI multipliers applied to the UI amounts; "1" for ordinary mints. */
  inputUiMultiplier: string;
  outputUiMultiplier: string;
};

export type CreateRaydiumClmmQuoteProviderArgs = {
  solanaRpcUrl?: string;
  connection?: Connection;
  /**
   * Sent on HTTP requests and the WebSocket handshake, for endpoints that authenticate by header.
   * A `connection` you pass in keeps its own HTTP headers; the live provider still uses these for its WebSocket.
   */
  rpcHeaders?: Record<string, string>;
  owner?: PublicKey | Keypair;
  poolIds: readonly string[];
  /** Called when a background epoch refresh fails. Quotes keep using the last known epoch. */
  onEpochRefreshError?: (error: unknown) => void;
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
  getUiMultiplier: (mint: string) => string;
};
