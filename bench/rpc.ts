// What a provider start and a first quote cost over RPC. Latency here belongs to the endpoint and to
// where this runs, so always read it together with both.
import { createRaydiumClmmQuoteProvider } from "../src/index.js";
import { benchConfig, instrumentedConnection, numberArg, percentiles, round, rpcHost, sleep, type RpcCall, writeResult } from "./lib.js";

const { rpcUrl, poolIds, inputMint, outputMint } = benchConfig();
const rounds = numberArg("rounds", 5);
const pauseMs = numberArg("pause-ms", 3000);
const amount = BigInt(numberArg("amount-raw", 25_000_000));

const initMs: number[] = [];
const firstQuoteMs: number[] = [];
const apiMs: number[] = [];
const allCalls: RpcCall[] = [];

for (let i = 0; i < rounds; i++) {
  const { connection, calls } = instrumentedConnection(rpcUrl);
  const start = performance.now();
  const provider = await createRaydiumClmmQuoteProvider({ connection, poolIds });
  initMs.push(performance.now() - start);

  const quoteStart = performance.now();
  await provider.fetchBaseInQuote({ inputMint, outputMint, amount });
  firstQuoteMs.push(performance.now() - quoteStart);
  allCalls.push(...calls);

  const apiStart = performance.now();
  await fetch(
    `https://transaction-v1.raydium.io/compute/swap-base-in?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=50&txVersion=V0`
  ).then((response) => response.text());
  apiMs.push(performance.now() - apiStart);

  console.log(`round ${i + 1}/${rounds}: init ${round(initMs[i]!, 0)} ms, ${calls.length} calls`);
  await sleep(pauseMs);
}

const methods = [...new Set(allCalls.map((call) => call.method))].map((method) => {
  const ofMethod = allCalls.filter((call) => call.method === method);
  return {
    method,
    perRound: round(ofMethod.length / rounds, 1),
    kbPerRound: round(ofMethod.reduce((sum, call) => sum + call.kb, 0) / rounds, 0),
    non200: ofMethod.filter((call) => call.status !== 200).length,
    latencyMs: percentiles(ofMethod.map((call) => call.ms))
  };
});

const result = {
  rpcHost: rpcHost(rpcUrl),
  pools: poolIds.length,
  rounds,
  initMs: percentiles(initMs),
  firstQuoteMs: percentiles(firstQuoteMs),
  raydiumApiMs: percentiles(apiMs),
  methods
};
console.dir(result, { depth: null });
console.log(`saved ${writeResult("rpc", result)}`);
