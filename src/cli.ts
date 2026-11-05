#!/usr/bin/env node
import "dotenv/config";
import { createRaydiumClmmQuoteProvider } from "./index.js";

type CliConfig = {
  solanaRpcUrl: string;
  poolIds: string[];
  inputMint: string;
  outputMint: string;
  amountUi: string;
  slippageBps: number;
  json: boolean;
};

function readConfig(): CliConfig {
  const solanaRpcUrl = getArg("--rpc") ?? process.env.SOLANA_RPC_URL;
  const poolIds = (getArg("--pools") ?? process.env.RAYDIUM_POOL_IDS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const inputMint = getArg("--input-mint") ?? process.env.INPUT_MINT;
  const outputMint = getArg("--output-mint") ?? process.env.OUTPUT_MINT;
  const amountUi = getArg("--amount-ui") ?? process.env.AMOUNT_UI;
  const slippageBps = Number(getArg("--slippage-bps") ?? process.env.SLIPPAGE_BPS ?? "50");
  const json = process.argv.includes("--json") || process.env.OUTPUT_JSON === "true";

  const missing = [
    ["SOLANA_RPC_URL or --rpc", solanaRpcUrl],
    ["RAYDIUM_POOL_IDS or --pools", poolIds.length > 0 ? "ok" : ""],
    ["INPUT_MINT or --input-mint", inputMint],
    ["OUTPUT_MINT or --output-mint", outputMint],
    ["AMOUNT_UI or --amount-ui", amountUi]
  ].filter(([, value]) => !value);

  if (missing.length > 0) {
    throw new Error(`Missing config: ${missing.map(([name]) => name).join(", ")}`);
  }
  if (!Number.isFinite(slippageBps) || slippageBps < 0) {
    throw new Error("SLIPPAGE_BPS must be a non-negative number");
  }

  return {
    solanaRpcUrl: solanaRpcUrl!,
    poolIds,
    inputMint: inputMint!,
    outputMint: outputMint!,
    amountUi: amountUi!,
    slippageBps,
    json
  };
}

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    printHelp();
    return;
  }

  const config = readConfig();
  const provider = await createRaydiumClmmQuoteProvider({
    solanaRpcUrl: config.solanaRpcUrl,
    // The token belongs to the endpoint in the environment: never send it to one given with --rpc.
    rpcHeaders: getArg("--rpc") || !process.env.SOLANA_RPC_TOKEN ? undefined : { "x-token": process.env.SOLANA_RPC_TOKEN },
    poolIds: config.poolIds
  });
  const quote = await provider.fetchBaseInUiQuote({
    inputMint: config.inputMint,
    outputMint: config.outputMint,
    amountUi: config.amountUi,
    slippageBps: config.slippageBps
  });

  if (config.json) {
    console.log(JSON.stringify(serializeBigInts(quote), null, 2));
    return;
  }

  console.log("Raydium CLMM local quote");
  console.log(`Pool:        ${quote.poolId}`);
  console.log(`Input mint:  ${quote.inputMint}`);
  console.log(`Output mint: ${quote.outputMint}`);
  console.log(`Input:       ${quote.inAmountUi} (${quote.inAmount.toString()} raw)`);
  console.log(`Output:      ${quote.outAmountUi} (${quote.outAmount.toString()} raw)`);
  console.log(`Min output:  ${quote.minOutAmountUi} (${quote.minOutAmount.toString()} raw)`);
  console.log(`Slippage:    ${config.slippageBps} bps`);
  console.log(`Fee:         ${(quote.feeRate * 10_000).toFixed(2)} bps`);
  console.log(`Impact:      ${quote.priceImpactPct}%`);
  if (quote.inputUiMultiplier !== "1" || quote.outputUiMultiplier !== "1") {
    console.log(`UI scaling:  input x${quote.inputUiMultiplier}, output x${quote.outputUiMultiplier}`);
  }
  for (const pool of quote.skippedPools) {
    console.log(`Skipped:     ${pool.poolId} (${pool.reason})`);
  }
}

function getArg(name: string): string | undefined {
  const prefix = `${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);

  const index = process.argv.indexOf(name);
  if (index >= 0) return process.argv[index + 1];
  return undefined;
}

function serializeBigInts(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializeBigInts);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, serializeBigInts(entry)])
    );
  }
  return value;
}

function printHelp(): void {
  console.log(`Raydium CLMM local quoter

Usage:
  npm run quote
  npm run quote -- --rpc <url> --pools <poolA,poolB> --input-mint <mint> --output-mint <mint> --amount-ui <amount>

Environment:
  SOLANA_RPC_URL       Solana mainnet RPC URL
  RAYDIUM_POOL_IDS     Comma-separated direct Raydium CLMM pool IDs
  INPUT_MINT           Input mint address
  OUTPUT_MINT          Output mint address
  AMOUNT_UI            Human/UI input amount
  SLIPPAGE_BPS         Optional, default 50
  OUTPUT_JSON          Optional, true for JSON output

Options:
  --json               Print full JSON quote
  --help               Show this help
`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
