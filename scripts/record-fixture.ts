// Records the RPC responses behind a provider start and a quote, for offline tests and benchmarks.
// Usage: tsx scripts/record-fixture.ts <output.json> <poolA,poolB,...> <inputMint> <outputMint>
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { Connection } from "@solana/web3.js";
import { createRaydiumClmmQuoteProvider } from "../src/index.js";
import { rpcKey, type RpcFixture } from "../test/helpers/rpc-replay.js";

const [output, pools, inputMint, outputMint] = process.argv.slice(2);
if (!output || !pools || !inputMint || !outputMint) {
  throw new Error("Usage: tsx scripts/record-fixture.ts <output.json> <poolA,poolB,...> <inputMint> <outputMint>");
}
const rpcUrl = process.env.SOLANA_RPC_URL;
if (!rpcUrl) throw new Error("SOLANA_RPC_URL is required");

const poolIds = pools.split(",");
const responses: RpcFixture["responses"] = {};

const recordingFetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const response = await fetch(url, init);
  if (response.ok) {
    const payload = (await response.clone().json()) as { result?: unknown };
    if (payload.result !== undefined) responses[rpcKey(String(init?.body))] = payload.result;
  }
  return response;
};

const token = process.env.SOLANA_RPC_TOKEN;
const connection = new Connection(rpcUrl, {
  commitment: "confirmed",
  fetch: recordingFetch,
  httpHeaders: token ? { "x-token": token } : undefined
});
const provider = await createRaydiumClmmQuoteProvider({ connection, poolIds });
await provider.fetchBaseInQuote({ inputMint, outputMint, amount: 1n });

const fixture: RpcFixture = { recordedAt: new Date().toISOString(), poolIds, responses };
writeFileSync(output, JSON.stringify(fixture));
console.log(`Recorded ${Object.keys(responses).length} RPC responses to ${output}`);
