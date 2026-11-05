# Benchmarks

Baseline taken on 2026-11-05 around 07:40 UTC, before any live-refresh work. Node 22.14 on a MacBook, on `api.mainnet-beta.solana.com`, with three SPYx/USDC pools.

Raw results go to `data/bench/` (not committed).

## Summary

| Question | Answer |
|---|---|
| Does the quote match the chain? | Yes: 22 of 23 simulated swaps exact, the other off by 0.0001 bps |
| How fast is a quote from memory? | 1.2 ms p50 with 3 pools |
| How many quotes per second? | About 750 at most on one thread |
| What does current state cost? | 2.1 to 2.5 s p50 and about 20 RPC calls, per refresh |
| How wrong does a held snapshot get? | Up to 4.2 bps in 15 minutes, in one window outside the US regular session |
| How wrong does the live provider get? | 0 bps in all 34 comparisons on QuickNode, over 10 quiet minutes |
| How fast do live updates arrive? | 334 ms p50 after the slot at `confirmed`, 73 ms at `processed` |

## Accuracy: `bench:accuracy`

Builds the real swap from the quote and runs it through `simulateTransaction` with signature checks off, then reads the output account's post-balance. Nothing is signed or sent. It simulates as an existing holder of the input token, and needs no key.

| Result | Cases |
|---|---|
| Exact to the raw unit | 22 |
| Off by 66 raw units in 6.46 billion (0.0001 bps) | 1 |
| The quoter refused: not enough tick arrays | 1 |

The three pools were each tested in both directions, from 25 to 50,000 USDC and from 0.01 to 10 SPYx. The pool account was byte-identical before and after each simulation, so no case is explained by the price moving. Tick arrays were not compared.

- **The one miss looks real.** It was the $50k buy on `4pCZCV`, the pool with tick spacing 1. The quote was above the simulation, and an earlier comparison at the same size also came out above Raydium's API, by 50 raw units. Treat quotes as very close, not as exact, on swaps crossing many ticks.
- **Remaining accounts work.** Every simulation used `remainingAccounts` from the quote as is.
- **Compute units:** 69,517 p50 and 278,341 max.

This covers one quiet moment, so it says nothing yet about a pool changing between the quote and execution.

## CPU: `bench:compute`

Offline, from the recorded fixture, so results compare across commits. Each row is 3,000 quotes.

| Size | 1 pool p50 / p99 (ms) | 3 pools p50 / p99 (ms) |
|---|---|---|
| $25 | 0.62 / 1.06 | 1.23 / 2.34 |
| $1,000 | 0.62 / 0.89 | 1.23 / 1.46 |
| $10,000 | 0.62 / 0.89 | 1.27 / 1.51 |
| $50,000 | 0.80 / 1.03 | 1.61 / 2.08 |
| $200,000 | Cannot fill | 2.72 / 3.05 |

Cost grows with the number of pools, because each is computed in turn, and with the ticks a swap crosses. Maximums reached 18 ms at the start of a run.

### Capacity

3 pools, $10k. Quotes arrive on a fixed schedule and latency counts from the scheduled time, so a stall also charges the quotes queued behind it.

| Target/s | Achieved/s | p50 (ms) | p99 (ms) |
|---|---|---|---|
| 100 | 100 | 1.3 | 1.4 |
| 500 | 500 | 1.3 | 51.9 |
| 1,000 | 735 | 962 | 1,785 |
| 2,000 | 765 | 4,115 | 7,996 |
| 4,000 | 757 | 10,413 | 21,191 |

The ceiling is about 750 quotes per second. Past it the queue grows without limit, so latency depends on how long the overload lasts. The 500/s tail already shows the margin running out. Quoting is synchronous CPU work, so it also delays anything else on the same event loop.

## RPC: `bench:rpc`

3 pools. These latencies belong to the public endpoint and this location, and a paid RPC near the validators will differ.

| Step | Before the epoch change (5 rounds) | After (3 rounds) |
|---|---|---|
| Create provider, p50 | 2,495 ms | 2,075 ms |
| Create provider, max | 5,096 ms | 2,099 ms |
| First quote, p50 | 185 ms | 12 ms, with no RPC call |
| Raydium API quote, p50 | 483 ms | 4,507 ms |

Creating a provider takes 19 to 20 `getMultipleAccounts` calls, one `getEpochInfo` and 471 KB. Seven of 102 calls hit a 429 in the first run and none in the second. Since this is the only refresh available today, refreshing often is not viable on the public endpoint.

The change in provider time is not attributable to the code: both runs are small and on a shared endpoint. Nor is the API's slowdown, which reached 13 s in one of the 3 rounds; the API is only a reference point here.

### Epoch

Quotes used to wait on `getEpochInfo` (about 185 ms) each time the SDK's 30 s cache expired, though only tokens with a transfer fee use the epoch. It is now read once at start and refreshed in the background, so no quote waits on the network. The 12 ms first quote is unoptimized code warming up, and later quotes take about 1.2 ms.

The tracker waits half the estimated time left in the epoch between refreshes. A simulation over a full epoch notices the rollover within about 30 s using at most 25 calls, including with slots slower than the estimate.

## Freshness: `bench:freshness`

One provider held for 15 minutes from 07:47 UTC and compared with a new one every 60 s. The pools trade around the clock; this window was outside the regular session of the underlying SPY. 30 samples, no failures.

| Snapshot age | Median error (bps) | Max error (bps) |
|---|---|---|
| 1 to 5 min | 0.58 | 0.58 |
| 5 to 15 min | 3.99 | 4.18 |
| Over 15 min | 4.00 | 4.00 |

- **The error comes in jumps.** It stayed under 1 bp for 8 minutes, then moved to about 4 bps within 2 minutes. A gradual-decay model would not describe this.
- **It changes sign.** The held snapshot first promised up to 0.58 bps too much, then about 4 bps too little.
- **Size did not matter.** $25 and $5,000 had nearly the same error.
- **The best pool never changed.**

For scale, the best pool's fee is 1 bp, so 4 bps is enough to invent or hide an arbitrage. This is a single window, so it does not bound the error in either direction. Pool activity may differ during the regular session of SPY (from 14:30 UTC in November), which is why it is worth repeating then and at other hours. Whether it actually differs is not measured yet.

## Live provider: `bench:live`

Two runs at the same time on QuickNode WebSocket, over 10 minutes from 08:52 UTC, from this MacBook. Every 60 s the live quote was compared with a fresh HTTP load.

| | `confirmed` | `processed` |
|---|---|---|
| Comparisons | 18 | 16 |
| Exact, to the raw unit | 18 | 16 |
| Pool updates received | 32 | 36 |
| Slot to update, p50 | 334 ms | 73 ms |
| Slot to update, p90 | 382 ms | 176 ms |
| Slot to update, max | 486 ms | 212 ms |
| Disconnects | 0 | 0 |
| Applying an update, p50 | 0.34 ms | 0.71 ms |

"Slot to update" runs from first seeing a slot on the same connection to receiving an account update from it. It shows how long the commitment and delivery take after the slot appears to this client, so it does not include the time for the slot notification itself to get here. Comparing endpoints by it needs care for that reason.

- **Comparisons are only meaningful at rest.** Each one needed the pools to stay still during the load, and all 34 did. No comparison covers the moment right after a burst of swaps.
- **Three reference loads failed**, and those samples were dropped. All three were the fresh HTTP load used for comparing, not the live provider, with "failed to get info for multiple accounts". They happened with both runs active; four loads run alone afterwards took 1.7 to 2.8 s, all with status 200. The cause, possibly a plan rate limit, is unconfirmed.
- **HTTP was not faster than the public RPC from here:** about 205 ms p50 per call against about 190 ms. Location probably dominates, so this says little about QuickNode from a server elsewhere.
- **`processed` is not free.** It can show state from a block that is later dropped, and these runs did not measure how often that happens or for how long a wrong state would last.

Not measured yet: a real network failure (only simulated in tests), bursts of swaps, US session hours, or Yellowstone gRPC.

## Reproducing

```bash
npm run bench:live -- --duration-sec 600 --interval-sec 60 --commitment confirmed
npm run bench:compute
npm run bench:rpc -- --rounds 5
npm run bench:accuracy -- --rounds 1
npm run bench:freshness -- --duration-sec 900 --interval-sec 60
```

Public RPCs often throttle `getTokenLargestAccounts`, in which case `bench:accuracy` falls back to recent traders of the pools. To choose who it simulates as, set `SIM_FUNDER_INPUT` and `SIM_FUNDER_OUTPUT` to wallet addresses. The sizes in `bench/accuracy.ts` are set for USDC to SPYx.

To refresh the test fixture, run `npm run fixture:record -- test/fixtures/spyx-usdc.json <pools> <inputMint> <outputMint>`, then update the values pinned in `test/quote.test.ts`.
