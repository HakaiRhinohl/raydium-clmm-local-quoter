// Live mode against a real endpoint: does the live state match a fresh read, and how quickly do updates
// arrive? Run it with the RPC you intend to use; these numbers belong to that endpoint and this location.
import { createRaydiumClmmQuoteProvider, createLiveRaydiumClmmQuoteProvider, type LiveEvent } from "../src/index.js";
import { benchConfig, instrumentedConnection, numberArg, percentiles, round, rpcHeaders, rpcHost, sleep, writeResult } from "./lib.js";

const { rpcUrl, poolIds, inputMint, outputMint } = benchConfig();
const durationSec = numberArg("duration-sec", 600);
const intervalSec = numberArg("interval-sec", 30);
const commitmentIndex = process.argv.indexOf("--commitment");
const commitment = commitmentIndex >= 0 ? (process.argv[commitmentIndex + 1] as "processed" | "confirmed") : "confirmed";
const amounts = [25_000_000n, 5_000_000_000n];

const poolUpdates: Extract<LiveEvent, { type: "pool-update" }>[] = [];
const syncs: number[] = [];
const disconnects: string[] = [];
const { connection, calls } = instrumentedConnection(rpcUrl);

const startedAt = Date.now();
const live = await createLiveRaydiumClmmQuoteProvider({
  connection,
  poolIds,
  commitment,
  rpcHeaders: rpcHeaders(),
  onEvent: (event) => {
    if (event.type === "pool-update") poolUpdates.push(event);
    if (event.type === "synced") syncs.push(event.durationMs);
    if (event.type === "disconnected") disconnects.push(event.reason);
  }
});
console.log(`live after ${Date.now() - startedAt} ms, commitment ${commitment}`);

const samples: { ageSec: number; amount: bigint; errorBps: number; quiet: boolean }[] = [];
let failures = 0;
while (Date.now() - startedAt < durationSec * 1000) {
  await sleep(intervalSec * 1000);
  try {
    // A fresh load takes seconds, so only a pool that stayed still during it gives a fair comparison.
    const updatesBefore = poolUpdates.length;
    const fresh = await createRaydiumClmmQuoteProvider({ connection, poolIds });
    const quiet = poolUpdates.length === updatesBefore;
    for (const amount of amounts) {
      const [held, now] = await Promise.all([
        live.fetchBaseInQuote({ inputMint, outputMint, amount }),
        fresh.fetchBaseInQuote({ inputMint, outputMint, amount })
      ]);
      const errorBps = round((Number(held.outAmount - now.outAmount) / Number(now.outAmount)) * 10_000, 4);
      samples.push({ ageSec: round((Date.now() - startedAt) / 1000, 0), amount, errorBps, quiet });
      console.log({ ageSec: samples[samples.length - 1]!.ageSec, amount, errorBps, quiet, updates: poolUpdates.length });
    }
  } catch (error) {
    failures++;
    console.log(`sample failed: ${error instanceof Error ? error.message.slice(0, 120) : error}`);
  }
}
live.close();

// Time from first seeing a slot to receiving an account update from it. Slot notifications come early
// in a slot, so this approximates propagation plus the wait for the chosen commitment.
const sinceSlot = poolUpdates.filter((update) => update.slotFirstSeenAtMs).map((update) => update.receivedAtMs - update.slotFirstSeenAtMs!);
const quiet = samples.filter((sample) => sample.quiet);
const result = {
  rpcHost: rpcHost(rpcUrl),
  commitment,
  startedAt: new Date(startedAt).toISOString(),
  durationSec,
  failures,
  disconnects,
  poolUpdates: poolUpdates.length,
  updatesByPool: Object.fromEntries(poolIds.map((id) => [id.slice(0, 6), poolUpdates.filter((update) => update.poolId === id).length])),
  syncMs: percentiles(syncs),
  applyMs: percentiles(poolUpdates.map((update) => update.applyMs)),
  msFromSlotToUpdate: percentiles(sinceSlot),
  quietComparisons: {
    n: quiet.length,
    exact: quiet.filter((sample) => sample.errorBps === 0).length,
    absErrorBps: percentiles(quiet.map((sample) => Math.abs(sample.errorBps)))
  },
  movingComparisons: {
    n: samples.length - quiet.length,
    absErrorBps: percentiles(samples.filter((sample) => !sample.quiet).map((sample) => Math.abs(sample.errorBps)))
  },
  httpCalls: calls.length,
  samples
};
console.dir({ ...result, samples: samples.length }, { depth: null });
console.log(`saved ${writeResult("live", result)}`);
