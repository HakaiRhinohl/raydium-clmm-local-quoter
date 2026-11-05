// CPU cost of quoting, offline from the recorded fixture: no network, so results compare across commits.
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import { createRaydiumClmmQuoteProvider, type RaydiumClmmQuoteProvider } from "../src/index.js";
import { loadFixture, replayConnection } from "../test/helpers/rpc-replay.js";
import { numberArg, percentiles, round, writeResult } from "./lib.js";

const fixture = loadFixture(new URL("../test/fixtures/spyx-usdc.json", import.meta.url));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const iterations = numberArg("iterations", 3000);
const rateSeconds = numberArg("rate-seconds", 5);

const load = (poolIds: string[]) => createRaydiumClmmQuoteProvider({ connection: replayConnection(fixture), poolIds });
const quoteUsd = (provider: RaydiumClmmQuoteProvider, usd: number) =>
  provider.fetchBaseInQuote({ inputMint: USDC, outputMint: SPYX, amount: BigInt(usd) * 1_000_000n });

const allPools = await load(fixture.poolIds);
const coldStart = performance.now();
await quoteUsd(allPools, 25);
const coldMs = round(performance.now() - coldStart);
console.log(`cold first quote (unoptimized JIT): ${coldMs} ms`);

const bySize: Record<string, unknown>[] = [];
for (const [label, provider] of [["1 pool", await load(fixture.poolIds.slice(0, 1))], ["3 pools", allPools]] as const) {
  for (const usd of [25, 1_000, 10_000, 50_000, 200_000]) {
    const fillable = await quoteUsd(provider, usd).then(() => true, () => false);
    if (!fillable) {
      bySize.push({ pools: label, usd, cannotFill: true });
      console.log(`${label} $${usd}: cannot fill`);
      continue;
    }
    const samples: number[] = [];
    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      await quoteUsd(provider, usd);
      samples.push(performance.now() - start);
    }
    const row = { pools: label, usd, ...percentiles(samples) };
    bySize.push(row);
    console.log(row);
  }
}

// Open-loop load: quotes arrive on a fixed schedule and latency counts from the scheduled time, so a
// stall also charges the quotes queued behind it (no coordinated omission).
const byRate: Record<string, unknown>[] = [];
for (const rate of [100, 500, 1000, 2000, 4000]) {
  const loop = monitorEventLoopDelay({ resolution: 1 });
  const heapBefore = process.memoryUsage().heapUsed;
  const total = rate * rateSeconds;
  const samples: number[] = [];
  const start = performance.now();
  loop.enable();
  for (let i = 0; i < total; i++) {
    const scheduled = start + (i / rate) * 1000;
    while (performance.now() < scheduled) await yieldToLoop();
    await quoteUsd(allPools, 10_000);
    samples.push(performance.now() - scheduled);
  }
  loop.disable();
  const row = {
    targetPerSec: rate,
    achievedPerSec: round(total / ((performance.now() - start) / 1000)),
    latencyMs: percentiles(samples),
    eventLoopDelayP99Ms: round(loop.percentile(99) / 1e6),
    heapDeltaMb: round((process.memoryUsage().heapUsed - heapBefore) / 1e6)
  };
  byRate.push(row);
  console.log(row);
}

console.log(`saved ${writeResult("compute", { fixtureRecordedAt: fixture.recordedAt, node: process.version, iterations, coldMs, bySize, byRate })}`);
