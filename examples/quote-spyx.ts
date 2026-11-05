import { createRaydiumClmmQuoteProvider } from "../src/index.js";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX_MINT = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const SPYX_USDC_POOLS = [
  "4pCZCVEiYyT4efNdXUdL2tJF8VGMgiMXrZWq6FiNXhRw",
  "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE",
  "7sHMnvE7WqP7vQFWJGEnMT4vZg6Za9K7PpddDoXJCqME"
];

const provider = await createRaydiumClmmQuoteProvider({
  solanaRpcUrl: process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
  poolIds: SPYX_USDC_POOLS
});

const quote = await provider.fetchBaseInUiQuote({
  inputMint: USDC_MINT,
  outputMint: SPYX_MINT,
  amountUi: "25",
  slippageBps: 50
});

console.log({
  poolId: quote.poolId,
  input: quote.inAmountUi,
  output: quote.outAmountUi,
  minOutput: quote.minOutAmountUi,
  feeBps: quote.feeRate * 10_000,
  priceImpactPct: quote.priceImpactPct
});
