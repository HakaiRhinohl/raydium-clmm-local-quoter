import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createRaydiumClmmQuoteProvider, type RaydiumClmmQuoteProvider } from "../src/index.js";
import {
  applyExBitmapAccount,
  applyPoolAccount,
  applyTickArrayAccount,
  desiredTickArrays,
  exBitmapAddress,
  keepOnlyTickArrays
} from "../src/live/pool-state.js";
import { fixtureAccountData, loadFixture, replayConnection } from "./helpers/rpc-replay.js";

// Two recordings of the same pools at different moments. Updating the older one with the accounts of
// the newer one has to give exactly what a provider built from the newer one gives.
const older = loadFixture(new URL("./fixtures/spyx-usdc.json", import.meta.url));
const newer = loadFixture(new URL("./fixtures/spyx-usdc-later.json", import.meta.url));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const CASES: [string, string, bigint][] = [
  [USDC, SPYX, 25_000_000n],
  [USDC, SPYX, 10_000_000_000n],
  [USDC, SPYX, 50_000_000_000n],
  [SPYX, USDC, 1_000_000n],
  [SPYX, USDC, 100_000_000n],
  [SPYX, USDC, 5_000_000_000n]
];

let stale: RaydiumClmmQuoteProvider;
let target: RaydiumClmmQuoteProvider;
const accounts = fixtureAccountData(newer);

const load = (fixture: typeof older) =>
  createRaydiumClmmQuoteProvider({ connection: replayConnection(fixture), poolIds: fixture.poolIds });

const quoteAll = async (provider: RaydiumClmmQuoteProvider) => {
  const results: unknown[] = [];
  for (const [inputMint, outputMint, amount] of CASES) {
    results.push(
      await provider.fetchBaseInQuote({ inputMint, outputMint, amount }).then(
        ({ raw: _raw, ...quote }) => quote,
        (error: Error) => error.message
      )
    );
  }
  return results;
};

before(async () => {
  stale = await load(older);
  target = await load(newer);
});

test("the two recordings really differ", async () => {
  assert.notDeepEqual(await quoteAll(stale), await quoteAll(target));
});

test("applying live accounts to a stale snapshot equals a fresh load", async () => {
  const before = stale.poolSnapshots[0];
  const beforePrice = before!.computePoolInfo.sqrtPriceX64.toString();

  stale.poolSnapshots.forEach((snapshot, index) => {
    const poolId = snapshot.poolInfo.id;
    let updated = applyPoolAccount(snapshot, accounts.get(poolId)!);
    const bitmap = accounts.get(exBitmapAddress(updated));
    if (bitmap) updated = applyExBitmapAccount(updated, bitmap);
    const desired = desiredTickArrays(updated);
    for (const address of desired) {
      const data = accounts.get(address);
      if (data) updated = applyTickArrayAccount(updated, address, data);
    }
    stale.poolSnapshots[index] = keepOnlyTickArrays(updated, new Set(desired));
  });

  assert.deepEqual(await quoteAll(stale), await quoteAll(target));
  assert.equal(before!.computePoolInfo.sqrtPriceX64.toString(), beforePrice, "the previous snapshot must not be mutated");
});

test("the desired tick arrays match the ones a fresh load fetched", () => {
  for (const snapshot of target.poolSnapshots) {
    const loaded = Object.values(snapshot.tickData[snapshot.poolInfo.id]!).map((tickArray) => tickArray.address.toBase58());
    assert.deepEqual(new Set(desiredTickArrays(snapshot)), new Set(loaded));
  }
});

test("a tick array no longer followed is dropped", () => {
  const snapshot = target.poolSnapshots[0]!;
  const [kept] = desiredTickArrays(snapshot);
  const pruned = keepOnlyTickArrays(snapshot, new Set([kept!]));
  assert.equal(Object.keys(pruned.tickData[snapshot.poolInfo.id]!).length, 1);
});
