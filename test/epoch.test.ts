import assert from "node:assert/strict";
import { test } from "node:test";
import type { EpochInfo } from "@solana/web3.js";
import { createEpochTracker, MIN_EPOCH_REFRESH_MS } from "../src/epoch.js";

const SLOTS_IN_EPOCH = 432_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));

function epochAt(absoluteSlot: number): EpochInfo {
  return {
    epoch: Math.floor(absoluteSlot / SLOTS_IN_EPOCH),
    slotIndex: absoluteSlot % SLOTS_IN_EPOCH,
    slotsInEpoch: SLOTS_IN_EPOCH,
    absoluteSlot
  };
}

test("does not refetch while a refresh is not due", async () => {
  let calls = 0;
  let time = 0;
  const tracker = await createEpochTracker({
    fetchEpochInfo: async () => (calls++, epochAt(0)),
    now: () => time
  });
  time = 1000;
  for (let i = 0; i < 100; i++) tracker.current();
  await flush();
  assert.equal(calls, 1);
});

test("a due refresh answers at once and updates in the background", async () => {
  const responses = [epochAt(0), epochAt(SLOTS_IN_EPOCH)];
  let time = 0;
  const tracker = await createEpochTracker({ fetchEpochInfo: async () => responses.shift()!, now: () => time });

  time = 365 * 24 * 3600 * 1000;
  assert.equal(tracker.current().epoch, 0);
  await flush();
  assert.equal(tracker.current().epoch, 1);
});

test("a hung RPC never blocks a quote and is not called twice", async () => {
  let calls = 0;
  let time = 0;
  const tracker = await createEpochTracker({
    fetchEpochInfo: () => {
      calls++;
      return calls === 1 ? Promise.resolve(epochAt(0)) : new Promise<EpochInfo>(() => {});
    },
    now: () => time
  });

  time = 365 * 24 * 3600 * 1000;
  for (let i = 0; i < 10; i++) assert.equal(tracker.current().epoch, 0);
  await flush();
  assert.equal(calls, 2);
});

test("a failed refresh keeps the last epoch, reports it and retries later", async () => {
  let calls = 0;
  let time = 0;
  const errors: unknown[] = [];
  const tracker = await createEpochTracker({
    fetchEpochInfo: async () => {
      calls++;
      if (calls === 2) throw new Error("rpc down");
      return epochAt(calls === 1 ? 0 : SLOTS_IN_EPOCH);
    },
    onRefreshError: (error) => errors.push(error),
    now: () => time
  });

  time = 365 * 24 * 3600 * 1000;
  tracker.current();
  await flush();
  assert.equal(tracker.current().epoch, 0);
  assert.equal(errors.length, 1);
  assert.equal(calls, 2);

  time += MIN_EPOCH_REFRESH_MS;
  tracker.current();
  await flush();
  assert.equal(tracker.current().epoch, 1);
});

// Simulates quoting across a whole epoch, with slots slower than the estimate.
for (const msPerSlot of [400, 450]) {
  test(`notices the rollover quickly using few calls, at ${msPerSlot} ms per slot`, async () => {
    let calls = 0;
    let time = 0;
    const firstSlot = SLOTS_IN_EPOCH * 800 + 1000;
    const slotAt = () => firstSlot + Math.floor(time / msPerSlot);
    const tracker = await createEpochTracker({
      fetchEpochInfo: async () => (calls++, epochAt(slotAt())),
      now: () => time
    });

    const rolloverAt = (SLOTS_IN_EPOCH * 801 - firstSlot) * msPerSlot;
    let noticedAt = Infinity;
    while (time < rolloverAt + 120_000 && noticedAt === Infinity) {
      time += 1000;
      const { epoch } = tracker.current();
      await flush();
      if (epoch === 801) noticedAt = time;
    }

    assert.ok(noticedAt - rolloverAt <= MIN_EPOCH_REFRESH_MS + 2000, `noticed ${noticedAt - rolloverAt} ms late`);
    assert.ok(calls <= 25, `${calls} RPC calls`);
  });
}
