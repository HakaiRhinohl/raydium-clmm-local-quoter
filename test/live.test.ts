import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { PoolInfoLayout } from "@raydium-io/raydium-sdk-v2";
import { createLiveRaydiumClmmQuoteProvider, LiveStateError, type LiveEvent, type LiveRaydiumClmmQuoteProvider } from "../src/index.js";
import { desiredTickArrays } from "../src/live/pool-state.js";
import { FakeRpcWs } from "./helpers/fake-rpc-ws.js";
import { fixtureAccountData, loadFixture, replayConnection } from "./helpers/rpc-replay.js";

const older = loadFixture(new URL("./fixtures/spyx-usdc.json", import.meta.url));
const newer = loadFixture(new URL("./fixtures/spyx-usdc-later.json", import.meta.url));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPYX = "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W";
const POOL = older.poolIds[0]!;
const QUOTE = { inputMint: USDC, outputMint: SPYX, amount: 25_000_000n };
const newerAccounts = fixtureAccountData(newer);
const olderAccounts = fixtureAccountData(older);

let server: FakeRpcWs;
let provider: LiveRaydiumClmmQuoteProvider | undefined;
const events: LiveEvent[] = [];

const sqrtPrice = (data: Buffer) => PoolInfoLayout.decode(data).sqrtPriceX64.toString();
const heldSqrtPrice = () => provider!.poolSnapshots[0]!.computePoolInfo.sqrtPriceX64.toString();

async function waitFor(condition: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const start = async (options: { delayMs?: number; heartbeatTimeoutMs?: number; resyncIntervalMs?: number } = {}) => {
  provider = await createLiveRaydiumClmmQuoteProvider({
    connection: replayConnection(older, { delayMs: options.delayMs, fallback: newer }),
    poolIds: older.poolIds,
    wsUrl: server.url,
    heartbeatTimeoutMs: options.heartbeatTimeoutMs ?? 2000,
    resyncIntervalMs: options.resyncIntervalMs,
    onEvent: (event) => events.push(event)
  });
  return provider;
};

before(async () => {
  server = await FakeRpcWs.start();
  assert.notEqual(sqrtPrice(olderAccounts.get(POOL)!), sqrtPrice(newerAccounts.get(POOL)!), "the fixtures must differ");
});

afterEach(() => {
  provider?.close();
  provider = undefined;
  events.length = 0;
  server.onAccountSubscribe = undefined;
  server.unsubscribed = [];
  server.startSlots();
});

after(() => server.close());

test("a pool update changes the next quote", async () => {
  const live = await start();
  const first = await live.fetchBaseInQuote(QUOTE);
  assert.equal(first.live.status, "live");

  server.pushAccount(POOL, newerAccounts.get(POOL)!, server.slot + 1);
  await waitFor(() => heldSqrtPrice() === sqrtPrice(newerAccounts.get(POOL)!), "pool update applied");

  const second = await live.fetchBaseInQuote(QUOTE);
  assert.notEqual(second.outAmount, first.outAmount);
  assert.ok(second.live.poolSlot > 1000);
});

test("subscribes to the pools, their tick arrays, their bitmaps and the slot", async () => {
  const live = await start();
  const subscribed = new Set(server.subscribedAccounts());
  for (const snapshot of live.poolSnapshots) {
    assert.ok(subscribed.has(snapshot.poolInfo.id));
    for (const address of desiredTickArrays(snapshot)) assert.ok(subscribed.has(address), address);
  }
});

test("an update older than the one held is ignored", async () => {
  await start();
  const slot = server.slot + 10;
  server.pushAccount(POOL, newerAccounts.get(POOL)!, slot);
  server.pushAccount(POOL, olderAccounts.get(POOL)!, slot - 1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(heldSqrtPrice(), sqrtPrice(newerAccounts.get(POOL)!));
});

test("an update that lands during startup is not lost", async () => {
  // Arrives after subscribing but before the slower HTTP load, which then returns older state.
  server.onAccountSubscribe = (address) => {
    if (address === POOL) server.pushAccount(POOL, newerAccounts.get(POOL)!, server.slot);
  };
  await start({ delayMs: 5 });
  assert.equal(heldSqrtPrice(), sqrtPrice(newerAccounts.get(POOL)!));
});

test("a periodic reload cannot roll back a newer update", async () => {
  await start({ resyncIntervalMs: 30 });
  server.pushAccount(POOL, newerAccounts.get(POOL)!, server.slot + 1);
  await waitFor(() => heldSqrtPrice() === sqrtPrice(newerAccounts.get(POOL)!), "pool update applied");

  const syncedBefore = events.filter((event) => event.type === "synced").length;
  await waitFor(() => events.filter((event) => event.type === "synced").length >= syncedBefore + 2, "two reloads");
  assert.equal(heldSqrtPrice(), sqrtPrice(newerAccounts.get(POOL)!));
});

test("a dropped connection stops quotes, then reconnects and resubscribes", async () => {
  const live = await start();
  const connectionsBefore = server.connections;

  server.dropClients();
  await waitFor(() => live.status() !== "live", "disconnect noticed");

  await assert.rejects(live.fetchBaseInQuote(QUOTE), LiveStateError);
  assert.ok((await live.fetchBaseInQuote({ ...QUOTE, allowStale: true })).outAmount > 0n, "allowStale opts in");

  await waitFor(() => live.status() === "live", "reconnected");
  assert.equal(server.connections, connectionsBefore + 1);
  assert.ok(server.subscribedAccounts().includes(POOL));

  server.pushAccount(POOL, newerAccounts.get(POOL)!, server.slot + 1);
  await waitFor(() => heldSqrtPrice() === sqrtPrice(newerAccounts.get(POOL)!), "update after reconnect");
});

test("a silent connection counts as dead even with the socket open", async () => {
  const live = await start({ heartbeatTimeoutMs: 150 });
  server.stopSlots();

  await waitFor(() => events.some((event) => event.type === "disconnected"), "silence noticed");
  await assert.rejects(live.fetchBaseInQuote(QUOTE), LiveStateError);

  server.startSlots();
  await waitFor(() => live.status() === "live", "recovered");
  assert.ok((await live.fetchBaseInQuote(QUOTE)).outAmount > 0n);
});

test("a corrupt update forces a clean resync instead of crashing", async () => {
  const live = await start();
  server.pushAccount(POOL, Buffer.alloc(10), server.slot + 1);
  await waitFor(() => events.some((event) => event.type === "disconnected"), "corrupt update noticed");
  await waitFor(() => live.status() === "live", "resynced");
  assert.ok((await live.fetchBaseInQuote(QUOTE)).outAmount > 0n);
});

test("the followed tick arrays move with the price", async () => {
  const live = await start();
  const before = desiredTickArrays(live.poolSnapshots[0]!);

  // Spacing 1 means 60 ticks per array, so this moves the current tick several arrays away.
  const moved = Buffer.from(olderAccounts.get(POOL)!);
  const offset = PoolInfoLayout.offsetOf("tickCurrent")!;
  moved.writeInt32LE(moved.readInt32LE(offset) + 600, offset);
  server.pushAccount(POOL, moved, server.slot + 1);

  await waitFor(() => server.unsubscribed.length > 0, "old tick arrays dropped");
  await waitFor(() => {
    const desired = desiredTickArrays(live.poolSnapshots[0]!);
    return desired.every((address) => server.subscribedAccounts().includes(address));
  }, "new tick arrays followed");

  const after = desiredTickArrays(live.poolSnapshots[0]!);
  assert.notDeepEqual(after, before);
  const held = Object.values(live.poolSnapshots[0]!.tickData[POOL]!).map((tickArray) => tickArray.address.toBase58());
  for (const address of held) assert.ok(after.includes(address), "no tick array is held outside the followed set");
});

test("close stops everything and quotes report it", async () => {
  const live = await start();
  const connectionsBefore = server.connections;
  live.close();
  assert.equal(live.status(), "closed");
  await assert.rejects(live.fetchBaseInQuote(QUOTE), LiveStateError);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(server.connections, connectionsBefore, "must not reconnect after close");
});

test("startup fails clearly when the WebSocket is unreachable", async () => {
  await assert.rejects(
    createLiveRaydiumClmmQuoteProvider({
      connection: replayConnection(older),
      poolIds: older.poolIds,
      wsUrl: "ws://127.0.0.1:1"
    }),
    /WebSocket connection failed/
  );
});
