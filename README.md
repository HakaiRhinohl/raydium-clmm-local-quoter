# Raydium CLMM Local Quoter

Local Raydium CLMM quotes from Solana RPC, without calling Raydium Trade API.

This is useful when you need fast quote reads for scanners, arbitrage bots, research scripts, or dashboards and you want to avoid `transaction-v1.raydium.io` rate limits.

## What It Does

- Loads one or more direct Raydium CLMM pools from Solana RPC.
- Computes exact-input quotes locally with Raydium SDK v2.
- Picks the pool with the best output amount.
- Returns raw amounts, UI amounts, min output, fee, price impact, pool id, and remaining accounts.

## What It Does Not Do

- No multi-hop routing.
- No Raydium Trade API fallback.
- No swap transaction builder.
- No wallet/private key handling.

## Setup

```bash
npm install
cp .env.example .env
npm run quote
```

Edit `.env`:

```env
SOLANA_RPC_URL=https://your-solana-rpc
RAYDIUM_POOL_IDS=pool_id_1,pool_id_2
INPUT_MINT=input_token_mint
OUTPUT_MINT=output_token_mint
AMOUNT_UI=25
SLIPPAGE_BPS=50
```

For SPYx/USDC, `.env.example` is already filled with the two known direct SPYx/USDC CLMM pools.

## CLI

Quote using `.env`:

```bash
npm run quote
```

Quote with flags:

```bash
npm run quote -- \
  --rpc https://your-solana-rpc \
  --pools 6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE,7sHMnvE7WqP7vQFWJGEnMT4vZg6Za9K7PpddDoXJCqME \
  --input-mint EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v \
  --output-mint XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W \
  --amount-ui 25 \
  --slippage-bps 50
```

JSON output:

```bash
npm run quote -- --json
```

## Library

```ts
import { createRaydiumClmmQuoteProvider } from "raydium-clmm-local-quoter";

const provider = await createRaydiumClmmQuoteProvider({
  solanaRpcUrl: "https://your-solana-rpc",
  poolIds: [
    "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE",
    "7sHMnvE7WqP7vQFWJGEnMT4vZg6Za9K7PpddDoXJCqME"
  ]
});

const quote = await provider.fetchBaseInUiQuote({
  inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  outputMint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
  amountUi: "25",
  slippageBps: 50
});

console.log(quote.outAmountUi);
```

Raw amount quote:

```ts
const quote = await provider.fetchBaseInQuote({
  inputMint: "input_mint",
  outputMint: "output_mint",
  amount: 25_000_000n,
  slippageBps: 50
});
```

## RPC Calls

This package uses RPC-backed Raydium SDK reads. The important RPC workload is:

- pool account reads through `getMultipleAccounts` / `getAccountInfo`;
- CLMM tick array reads;
- `getEpochInfo` for local CLMM quote math.

A paid Solana RPC is recommended for frequent scanning.

## Notes

Use direct CLMM pools only. If your input/output mints are not both present in at least one configured pool, the quote will fail clearly instead of routing through other pools.
