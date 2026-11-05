import assert from "node:assert/strict";
import net from "node:net";
import { before, test } from "node:test";
import { createRaydiumClmmQuoteProvider } from "../src/index.js";
import type { RaydiumClmmQuoteProvider } from "../src/index.js";
import { loadFixture, replayConnection } from "./helpers/rpc-replay.js";

// Real mainnet state recorded on 2026-11-05 (scripts/record-fixture.ts). The pinned numbers
// guard against regressions; they are not an accuracy proof, which is what bench:accuracy is for.
const fixture = loadFixture(new URL("./fixtures/spyx-usdc.json", import.meta.url));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const [BEST_POOL, MID_POOL, THIN_POOL] = fixture.poolIds as [string, string, string];

let provider: RaydiumClmmQuoteProvider;

before(async () => {
  // The README promises no Raydium API dependency: any socket opened here fails the suite.
  net.Socket.prototype.connect = () => {
    throw new Error("Network access attempted during offline test");
  };
  provider = await createRaydiumClmmQuoteProvider({
    connection: replayConnection(fixture),
    poolIds: fixture.poolIds
  });
});

test("picks the pool with the best output, in either direction", async () => {
  const buy = await provider.fetchBaseInQuote({ inputMint: USDC, outputMint: SPYX, amount: 25_000_000n });
  assert.equal(buy.poolId, BEST_POOL);
  assert.equal(buy.outAmount, 3240165n);
  assert.equal(buy.minOutAmount, 3223964n);
  assert.deepEqual(buy.skippedPools, []);

  const sell = await provider.fetchBaseInQuote({ inputMint: SPYX, outputMint: USDC, amount: 100_000_000n });
  assert.equal(sell.poolId, BEST_POOL);
  assert.equal(sell.outAmount, 771377150n);
});

test("a pool that cannot fill is reported without hiding one that can", async () => {
  const quote = await provider.fetchBaseInQuote({ inputMint: USDC, outputMint: SPYX, amount: 50_000_000_000n });
  assert.equal(quote.poolId, BEST_POOL);
  assert.equal(quote.outAmount, 6462360966n);
  assert.deepEqual(quote.skippedPools.map((pool) => pool.poolId), [THIN_POOL]);
  assert.match(quote.skippedPools[0]!.reason, /tickArray/);
});

test("the result does not depend on pool order", async () => {
  const reversed = await createRaydiumClmmQuoteProvider({
    connection: replayConnection(fixture),
    poolIds: [THIN_POOL, MID_POOL, BEST_POOL]
  });
  const quote = await reversed.fetchBaseInQuote({ inputMint: USDC, outputMint: SPYX, amount: 50_000_000_000n });
  assert.equal(quote.poolId, BEST_POOL);
  assert.equal(quote.outAmount, 6462360966n);
});

test("when no pool can fill, the error names every pool and why", async () => {
  await assert.rejects(
    provider.fetchBaseInQuote({ inputMint: USDC, outputMint: SPYX, amount: 10_000_000_000_000n }),
    (error: Error) => {
      for (const poolId of fixture.poolIds) assert.ok(error.message.includes(poolId), poolId);
      assert.match(error.message, /not found next tick info/);
      return true;
    }
  );
});

test("a pair outside the configured pools fails clearly", async () => {
  await assert.rejects(
    provider.fetchBaseInUiQuote({ inputMint: "So11111111111111111111111111111111111111112", outputMint: USDC, amountUi: "1" }),
    /is not present in the configured Raydium CLMM pools/
  );
});

test("UI amounts apply the output mint's scaled multiplier, raw amounts do not", async () => {
  const quote = await provider.fetchBaseInUiQuote({ inputMint: USDC, outputMint: SPYX, amountUi: "25" });
  assert.equal(quote.outAmount, 3240165n);
  assert.equal(quote.outputUiMultiplier, "1.007474126658766");
  assert.equal(quote.inputUiMultiplier, "1");
  assert.equal(quote.outAmountUi, "0.03264382");
  assert.equal(quote.inAmountUi, "25");
});

test("a UI input on a scaled mint converts to fewer raw units", async () => {
  const quote = await provider.fetchBaseInUiQuote({ inputMint: SPYX, outputMint: USDC, amountUi: "1" });
  assert.equal(quote.inAmount, 99258132n);
  assert.equal(quote.inputUiMultiplier, "1.007474126658766");
  assert.equal(quote.outAmountUi, "765.654792");
});

test("quotes never wait on the RPC, starting with the very first", async () => {
  let calls = 0;
  const fresh = await createRaydiumClmmQuoteProvider({
    connection: replayConnection(fixture, () => calls++),
    poolIds: fixture.poolIds
  });
  const callsAfterStart = calls;
  for (let i = 0; i < 20; i++) {
    await fresh.fetchBaseInQuote({ inputMint: USDC, outputMint: SPYX, amount: 25_000_000n });
  }
  assert.equal(calls, callsAfterStart);
});
