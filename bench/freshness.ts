// How wrong a held snapshot gets as it ages: holds one provider and compares it with a new one on an
// interval. Only meaningful while the market moves, so run it during US trading hours as well.
import { createRaydiumClmmQuoteProvider, type RaydiumClmmQuoteProvider } from "../src/index.js";
import { benchConfig, instrumentedConnection, numberArg, percentiles, round, rpcHost, sleep, writeResult } from "./lib.js";

const { rpcUrl, poolIds, inputMint, outputMint } = benchConfig();
const durationSec = numberArg("duration-sec", 600);
const intervalSec = numberArg("interval-sec", 30);
const amounts = [25_000_000n, 5_000_000_000n];

const quote = (provider: RaydiumClmmQuoteProvider, amount: bigint) => provider.fetchBaseInQuote({ inputMint, outputMint, amount });

const { connection } = instrumentedConnection(rpcUrl);
const held = await createRaydiumClmmQuoteProvider({ connection, poolIds });
const startMs = Date.now();
const startSlot = await connection.getSlot();
const samples: Record<string, unknown>[] = [];
let failures = 0;

while (Date.now() - startMs < durationSec * 1000) {
  await sleep(intervalSec * 1000);
  try {
    const fresh = await createRaydiumClmmQuoteProvider({ connection, poolIds });
    const slot = await connection.getSlot();
    for (const amount of amounts) {
      const [old, now] = await Promise.all([quote(held, amount), quote(fresh, amount)]);
      // Positive: the held snapshot promises more than is really available.
      const errorBps = (Number(old.outAmount - now.outAmount) / Number(now.outAmount)) * 10_000;
      const sample = {
        ageSec: round((Date.now() - startMs) / 1000, 0),
        ageSlots: slot - startSlot,
        amount,
        errorBps: round(errorBps, 3),
        bestPoolChanged: old.poolId !== now.poolId
      };
      samples.push(sample);
      console.log(sample);
    }
  } catch (error) {
    failures++;
    console.log(`sample failed: ${error instanceof Error ? error.message.slice(0, 120) : error}`);
  }
}

const buckets = [60, 300, 900, 3600, Infinity].map((maxAge, index, all) => {
  const minAge = index === 0 ? 0 : all[index - 1]!;
  const inBucket = samples.filter((sample) => (sample.ageSec as number) > minAge && (sample.ageSec as number) <= maxAge);
  return { ageSec: `${minAge}-${maxAge}`, absErrorBps: percentiles(inBucket.map((sample) => Math.abs(sample.errorBps as number))) };
}).filter((bucket) => bucket.absErrorBps.n > 0);

const result = { rpcHost: rpcHost(rpcUrl), startedAt: new Date(startMs).toISOString(), durationSec, intervalSec, failures, buckets, samples };
console.dir({ ...result, samples: samples.length }, { depth: null });
console.log(`saved ${writeResult("freshness", result)}`);
