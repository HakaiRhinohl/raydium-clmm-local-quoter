# Raydium CLMM Local Quoter

Local Raydium CLMM quotes from Solana RPC, without calling Raydium Trade API.

This is useful when you need fast quote reads for scanners, arbitrage bots, research scripts, or dashboards and you want to avoid `transaction-v1.raydium.io` rate limits.

## What It Does

- Loads one or more direct Raydium CLMM pools from Solana RPC.
- Computes exact-input quotes locally with Raydium SDK v2.
- Picks the pool with the best output amount.
- Returns raw amounts, UI amounts, min output, fee, price impact, pool id, and remaining accounts.
- Reports pools that could not fill the amount in `skippedPools`, without hiding a pool that can.
- Applies the Token-2022 scaled-UI multiplier to UI amounts (raw amounts are never scaled).

## Static And Live Providers

`createRaydiumClmmQuoteProvider` reads pool state once and every later quote uses that snapshot. It suits one-off quotes and research. For anything long-running, use the live provider, which follows the pools over WebSocket:

```ts
import { createLiveRaydiumClmmQuoteProvider, LiveStateError } from "raydium-clmm-local-quoter";

const provider = await createLiveRaydiumClmmQuoteProvider({
  solanaRpcUrl: "https://your-solana-rpc",
  poolIds: ["pool_id_1", "pool_id_2"]
});

try {
  const quote = await provider.fetchBaseInQuote({ inputMint, outputMint, amount: 25_000_000n });
  console.log(quote.outAmount, quote.live);
} catch (error) {
  if (error instanceof LiveStateError) {
    // Disconnected or resyncing: there is no trustworthy price right now.
  }
}

provider.close(); // The open connection keeps the process alive until then.
```

- **It follows** each pool, its tick arrays and its bitmap extension, and moves the followed tick arrays with the price.
- **It fails closed.** With the connection down, resyncing or silent, quotes reject with `LiveStateError` rather than return an old price. Pass `allowStale: true` to opt out.
- **It recovers.** It reconnects with backoff and reloads everything, since anything sent while disconnected is gone.
- **It reloads every 5 minutes** (`resyncIntervalMs`) to pick up what is not followed live: AMM fee config and mint settings such as the UI multiplier. A change to those can take that long to appear.
- **`quote.live.poolSlot` lagging `chainSlot` is normal.** A pool without swaps has no updates. `msSinceLastSlot` is what shows the connection is alive.

Updates to different accounts arrive separately, so for an instant after a liquidity change the pool and its tick arrays can disagree. Swaps do not change the tick data a quote reads.

With `commitment: "processed"` updates arrive sooner, but can come from a block that is later dropped, and that state stays until the next update or reload.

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

For SPYx/USDC, `.env.example` is already filled with three direct SPYx/USDC CLMM pools. This list is manual: a pool you do not configure is never considered, even if it has the best price.

## CLI

Quote using `.env`:

```bash
npm run quote
```

Quote with flags:

```bash
npm run quote -- \
  --rpc https://your-solana-rpc \
  --pools 4pCZCVEiYyT4efNdXUdL2tJF8VGMgiMXrZWq6FiNXhRw,6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE,7sHMnvE7WqP7vQFWJGEnMT4vZg6Za9K7PpddDoXJCqME \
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
    "4pCZCVEiYyT4efNdXUdL2tJF8VGMgiMXrZWq6FiNXhRw",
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

## Tests And Benchmarks

```bash
npm test                 # offline, from recorded mainnet state
npm run bench:compute    # offline CPU cost and capacity
npm run bench:rpc        # live: cost of creating a provider
npm run bench:accuracy   # live: quote vs simulated on-chain swap (nothing signed or sent)
npm run bench:freshness  # live: how wrong a held snapshot gets
npm run bench:live       # live: live provider vs a fresh read, and update latency
```

Results and how to read them are in [BENCHMARKS.md](BENCHMARKS.md).

## RPC Calls

This package uses RPC-backed Raydium SDK reads. The important RPC workload is:

- pool account reads through `getMultipleAccounts` / `getAccountInfo`;
- CLMM tick array reads;
- `getEpochInfo` once at start, then a few background refreshes per epoch. Quotes never wait on it.

A paid Solana RPC is recommended for frequent scanning.

## Notes

Use direct CLMM pools only. If your input/output mints are not both present in at least one configured pool, the quote will fail clearly instead of routing through other pools.
