import { Connection, PublicKey, type Commitment } from "@solana/web3.js";
import { createRaydiumClmmQuoteProvider } from "../index.js";
import type {
  BaseInQuoteArgs,
  BaseInUiQuoteArgs,
  CreateRaydiumClmmQuoteProviderArgs,
  RaydiumClmmPoolSnapshot,
  RaydiumClmmQuote,
  RaydiumClmmQuoteProvider,
  RaydiumClmmUiQuote
} from "../types.js";
import { AccountStream } from "./account-stream.js";
import {
  applyExBitmapAccount,
  applyPoolAccount,
  applyTickArrayAccount,
  desiredTickArrays,
  exBitmapAddress,
  keepOnlyTickArrays
} from "./pool-state.js";

const MAX_ACCOUNTS_PER_FETCH = 100;
const MAX_BACKOFF_MS = 10_000;
const SYNC_TIMEOUT_MS = 60_000;

export type LiveStatus = "syncing" | "live" | "reconnecting" | "closed";

export type LiveQuoteInfo = {
  status: LiveStatus;
  /** Slot of the last state seen for the chosen pool. On a quiet pool this lags the chain, and that is fine. */
  poolSlot: number;
  chainSlot: number;
  /** Time since the connection last proved alive. This, not poolSlot, is what says the state can be trusted. */
  msSinceLastSlot: number;
};

export type LiveEvent =
  | { type: "pool-update"; poolId: string; slot: number; receivedAtMs: number; applyMs: number; slotFirstSeenAtMs?: number }
  | { type: "synced"; durationMs: number }
  | { type: "disconnected"; reason: string }
  | { type: "resync-failed"; reason: string };

export type CreateLiveProviderArgs = CreateRaydiumClmmQuoteProviderArgs & {
  /** Defaults to the RPC URL with ws:// or wss://. */
  wsUrl?: string;
  /** "processed" is faster, but can show state from a block that is later dropped. Default "confirmed". */
  commitment?: Commitment;
  /** Full reload that also picks up what is not followed live: fee config and mint settings. Default 5 min. */
  resyncIntervalMs?: number;
  /** With no new slot for this long the connection counts as dead, even if the socket looks open. Default 5 s. */
  heartbeatTimeoutMs?: number;
  onEvent?: (event: LiveEvent) => void;
};

export type LiveRaydiumClmmQuoteProvider = {
  connection: Connection;
  readonly poolSnapshots: RaydiumClmmPoolSnapshot[];
  /** Rejects with LiveStateError when the state cannot be trusted, unless allowStale is set. */
  fetchBaseInQuote: (args: BaseInQuoteArgs & LiveQuoteOptions) => Promise<RaydiumClmmQuote & { live: LiveQuoteInfo }>;
  fetchBaseInUiQuote: (args: BaseInUiQuoteArgs & LiveQuoteOptions) => Promise<RaydiumClmmUiQuote & { live: LiveQuoteInfo }>;
  getMintDecimals: (mint: string) => number;
  getUiMultiplier: (mint: string) => string;
  status: () => LiveStatus;
  /** Must be called to let the process exit: the open connection keeps it alive. */
  close: () => void;
};

export type LiveQuoteOptions = { allowStale?: boolean };

export class LiveStateError extends Error {
  constructor(readonly status: LiveStatus, reason: string) {
    super(`Live pool state cannot be trusted (${status}): ${reason}`);
    this.name = "LiveStateError";
  }
}

/** Keeps pool snapshots current from account subscriptions, so quotes reflect swaps as they land. */
export async function createLiveRaydiumClmmQuoteProvider(args: CreateLiveProviderArgs): Promise<LiveRaydiumClmmQuoteProvider> {
  if (args.poolIds.length === 0) throw new Error("At least one Raydium CLMM pool id is required");
  const commitment = args.commitment ?? "confirmed";
  const heartbeatTimeoutMs = args.heartbeatTimeoutMs ?? 5_000;
  const connection =
    args.connection ?? new Connection(requiredRpcUrl(args.solanaRpcUrl), { commitment: "confirmed", httpHeaders: args.rpcHeaders });
  const wsUrl = args.wsUrl ?? toWsUrl(connection.rpcEndpoint);
  const poolIndex = new Map(args.poolIds.map((poolId, index) => [poolId, index]));

  let inner: RaydiumClmmQuoteProvider | undefined;
  let stream: AccountStream | undefined;
  let status: LiveStatus = "syncing";
  let generation = 0;
  let chainSlot = 0;
  let lastSlotAtMs = 0;
  let syncSlot = 0;
  let backoffMs = 250;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let resyncing = false;

  // The newest state seen per account. Each notification carries the whole account, so re-applying
  // the last one after a reload can never lose an update that raced with it.
  const latest = new Map<string, { slot: number; data: Buffer }>();
  const poolSlots = new Map<string, number>();
  const followedTickArrays = new Map<string, Set<string>>();
  const tickArrayOwner = new Map<string, string>();
  const exBitmapOwner = new Map<string, string>();
  const windowsInFlight = new Set<string>();
  const slotSeenAt = new Map<number, number>();

  const updateSnapshot = (poolId: string, update: (snapshot: RaydiumClmmPoolSnapshot) => RaydiumClmmPoolSnapshot) => {
    const index = poolIndex.get(poolId)!;
    inner!.poolSnapshots[index] = update(inner!.poolSnapshots[index]!);
  };

  const applyLatest = (provider: RaydiumClmmQuoteProvider) => {
    for (const [poolId, index] of poolIndex) {
      const seen = latest.get(poolId);
      if (seen) provider.poolSnapshots[index] = applyPoolAccount(provider.poolSnapshots[index]!, seen.data);
    }
    for (const [address, poolId] of tickArrayOwner) {
      const seen = latest.get(address);
      const index = poolIndex.get(poolId)!;
      if (seen?.data.length) provider.poolSnapshots[index] = applyTickArrayAccount(provider.poolSnapshots[index]!, address, seen.data);
    }
    for (const [address, poolId] of exBitmapOwner) {
      const seen = latest.get(address);
      const index = poolIndex.get(poolId)!;
      if (seen?.data.length) provider.poolSnapshots[index] = applyExBitmapAccount(provider.poolSnapshots[index]!, seen.data);
    }
  };

  /** Subscribes first and reads second, so a change between the two steps still reaches us. */
  const followAccounts = async (
    activeStream: AccountStream,
    addresses: string[],
    onFetched: (address: string, data: Buffer) => void
  ) => {
    await Promise.all(addresses.map((address) => activeStream.subscribeAccount(address)));
    for (let start = 0; start < addresses.length; start += MAX_ACCOUNTS_PER_FETCH) {
      const chunk = addresses.slice(start, start + MAX_ACCOUNTS_PER_FETCH);
      const accounts = await connection.getMultipleAccountsInfo(chunk.map((address) => new PublicKey(address)), commitment);
      accounts.forEach((account, index) => {
        if (account) onFetched(chunk[index]!, account.data);
      });
    }
  };

  /** Moves the followed tick arrays with the price. Runs once at a time per pool until it settles. */
  const syncTickWindow = async (poolId: string, activeGeneration: number): Promise<void> => {
    if (windowsInFlight.has(poolId)) return;
    windowsInFlight.add(poolId);
    try {
      while (activeGeneration === generation && stream) {
        const index = poolIndex.get(poolId)!;
        const desired = new Set(desiredTickArrays(inner!.poolSnapshots[index]!));
        const followed = followedTickArrays.get(poolId) ?? new Set<string>();
        const toAdd = [...desired].filter((address) => !followed.has(address));
        const toRemove = [...followed].filter((address) => !desired.has(address));
        if (toAdd.length === 0 && toRemove.length === 0) return;

        const activeStream = stream;
        for (const address of toAdd) tickArrayOwner.set(address, poolId);
        await followAccounts(activeStream, toAdd, (address, data) => {
          if (!latest.has(address)) updateSnapshot(poolId, (snapshot) => applyTickArrayAccount(snapshot, address, data));
        });
        if (activeGeneration !== generation) return;
        await Promise.all(toRemove.map((address) => activeStream.unsubscribeAccount(address)));
        for (const address of toRemove) {
          tickArrayOwner.delete(address);
          latest.delete(address);
        }
        followedTickArrays.set(poolId, desired);
        updateSnapshot(poolId, (snapshot) => keepOnlyTickArrays(snapshot, desired));
      }
    } catch (error) {
      if (activeGeneration === generation) disconnect(`tick window update failed: ${errorMessage(error)}`);
    } finally {
      windowsInFlight.delete(poolId);
    }
  };

  const onAccount = (address: string, data: Buffer, slot: number) => {
    const previous = latest.get(address);
    if (previous && slot < previous.slot) return;
    latest.set(address, { slot, data });
    if (status !== "live" || !inner) return; // A reload in progress picks this up from `latest`.

    try {
      if (poolIndex.has(address)) {
        const start = performance.now();
        updateSnapshot(address, (snapshot) => applyPoolAccount(snapshot, data));
        const applyMs = performance.now() - start;
        poolSlots.set(address, slot);
        args.onEvent?.({
          type: "pool-update",
          poolId: address,
          slot,
          receivedAtMs: Date.now(),
          applyMs,
          slotFirstSeenAtMs: slotSeenAt.get(slot)
        });
        void syncTickWindow(address, generation);
      } else if (data.length > 0) {
        const tickOwner = tickArrayOwner.get(address);
        const bitmapOwner = exBitmapOwner.get(address);
        if (tickOwner) updateSnapshot(tickOwner, (snapshot) => applyTickArrayAccount(snapshot, address, data));
        if (bitmapOwner) {
          updateSnapshot(bitmapOwner, (snapshot) => applyExBitmapAccount(snapshot, data));
          void syncTickWindow(bitmapOwner, generation);
        }
      }
    } catch (error) {
      disconnect(`could not apply an update for ${address}: ${errorMessage(error)}`);
    }
  };

  const onSlot = (slot: number) => {
    chainSlot = Math.max(chainSlot, slot);
    lastSlotAtMs = Date.now();
    if (!slotSeenAt.has(slot)) slotSeenAt.set(slot, lastSlotAtMs);
    if (slotSeenAt.size > 512) slotSeenAt.delete(slotSeenAt.keys().next().value!);
  };

  /** Loads everything over HTTP, then follows the accounts that depend on it. Works on a provider not yet in use. */
  const loadProvider = async (activeStream: AccountStream): Promise<RaydiumClmmQuoteProvider> => {
    syncSlot = await connection.getSlot(commitment);
    const provider = await createRaydiumClmmQuoteProvider({ ...args, connection, poolIds: args.poolIds });
    applyLatest(provider);

    for (const [poolId, index] of poolIndex) {
      const snapshot = provider.poolSnapshots[index]!;
      const bitmap = exBitmapAddress(snapshot);
      const desired = new Set(desiredTickArrays(snapshot));
      for (const address of desired) tickArrayOwner.set(address, poolId);
      exBitmapOwner.set(bitmap, poolId);
      await followAccounts(activeStream, [bitmap], (_address, data) => {
        provider.poolSnapshots[index] = applyExBitmapAccount(provider.poolSnapshots[index]!, data);
      });
      await followAccounts(activeStream, [...desired], (address, data) => {
        provider.poolSnapshots[index] = applyTickArrayAccount(provider.poolSnapshots[index]!, address, data);
      });
      const previous = followedTickArrays.get(poolId);
      for (const address of previous ?? []) {
        if (!desired.has(address)) {
          await activeStream.unsubscribeAccount(address);
          tickArrayOwner.delete(address);
          latest.delete(address);
        }
      }
      followedTickArrays.set(poolId, desired);
      provider.poolSnapshots[index] = keepOnlyTickArrays(provider.poolSnapshots[index]!, desired);
    }
    applyLatest(provider);
    return provider;
  };

  const connect = async (): Promise<void> => {
    const activeGeneration = ++generation;
    const startedAt = performance.now();
    latest.clear();
    followedTickArrays.clear();
    tickArrayOwner.clear();
    exBitmapOwner.clear();

    const activeStream = await AccountStream.open(
      wsUrl,
      commitment,
      {
        onAccount: (address, data, slot) => {
          if (activeGeneration === generation) onAccount(address, data, slot);
        },
        onSlot: (slot) => {
          if (activeGeneration === generation) onSlot(slot);
        },
        onClose: (reason) => {
          if (activeGeneration === generation) disconnect(reason);
        }
      },
      args.rpcHeaders
    );
    if (activeGeneration !== generation) {
      activeStream.close();
      return;
    }
    stream = activeStream;

    await activeStream.subscribeSlots();
    await Promise.all(args.poolIds.map((poolId) => activeStream.subscribeAccount(poolId)));
    const provider = await loadProvider(activeStream);
    if (activeGeneration !== generation) return;

    inner = provider;
    lastSlotAtMs = Date.now();
    backoffMs = 250;
    status = "live";
    args.onEvent?.({ type: "synced", durationMs: performance.now() - startedAt });
    for (const poolId of args.poolIds) void syncTickWindow(poolId, activeGeneration);
  };

  const disconnect = (reason: string) => {
    if (status === "closed") return;
    generation++;
    stream?.close();
    stream = undefined;
    status = "reconnecting";
    args.onEvent?.({ type: "disconnected", reason });
    scheduleReconnect();
  };

  const scheduleReconnect = () => {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(async () => {
      try {
        await withTimeout(connect(), SYNC_TIMEOUT_MS, "sync");
      } catch (error) {
        if ((status as LiveStatus) === "closed") return;
        generation++;
        stream?.close();
        stream = undefined;
        args.onEvent?.({ type: "disconnected", reason: errorMessage(error) });
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
        scheduleReconnect();
      }
    }, backoffMs);
  };

  const resync = async () => {
    if (status !== "live" || resyncing || !stream) return;
    resyncing = true;
    const activeGeneration = generation;
    const startedAt = performance.now();
    try {
      const provider = await loadProvider(stream);
      if (activeGeneration !== generation) return;
      applyLatest(provider);
      inner = provider;
      args.onEvent?.({ type: "synced", durationMs: performance.now() - startedAt });
    } catch (error) {
      // The stream is still fine, so keep serving; the next interval tries again.
      args.onEvent?.({ type: "resync-failed", reason: errorMessage(error) });
    } finally {
      resyncing = false;
    }
  };

  const watchdog = setInterval(() => {
    if (status === "live" && Date.now() - lastSlotAtMs > heartbeatTimeoutMs) disconnect(`no new slot for ${heartbeatTimeoutMs} ms`);
  }, Math.max(100, heartbeatTimeoutMs / 4));
  const resyncTimer = setInterval(() => void resync(), args.resyncIntervalMs ?? 300_000);
  watchdog.unref();
  resyncTimer.unref();

  const close = () => {
    status = "closed";
    generation++;
    clearInterval(watchdog);
    clearInterval(resyncTimer);
    clearTimeout(reconnectTimer);
    stream?.close();
    stream = undefined;
  };

  try {
    await withTimeout(connect(), SYNC_TIMEOUT_MS, "sync");
    if (!inner) throw new Error("connection lost during startup");
  } catch (error) {
    close();
    throw error;
  }

  const trusted = (options: LiveQuoteOptions): RaydiumClmmQuoteProvider => {
    if (!inner) throw new LiveStateError(status, "no state loaded");
    if (options.allowStale) return inner;
    if (status !== "live") throw new LiveStateError(status, "not connected");
    const silentMs = Date.now() - lastSlotAtMs;
    if (silentMs > heartbeatTimeoutMs) throw new LiveStateError(status, `no new slot for ${silentMs} ms`);
    return inner;
  };

  const liveInfo = (poolId: string): LiveQuoteInfo => ({
    status,
    poolSlot: Math.max(poolSlots.get(poolId) ?? 0, syncSlot),
    chainSlot,
    msSinceLastSlot: Date.now() - lastSlotAtMs
  });

  return {
    connection,
    get poolSnapshots() {
      return inner!.poolSnapshots;
    },
    getMintDecimals: (mint) => inner!.getMintDecimals(mint),
    getUiMultiplier: (mint) => inner!.getUiMultiplier(mint),
    status: () => status,
    close,
    fetchBaseInQuote: async ({ allowStale, ...quoteArgs }) => {
      const quote = await trusted({ allowStale }).fetchBaseInQuote(quoteArgs);
      return { ...quote, live: liveInfo(quote.poolId) };
    },
    fetchBaseInUiQuote: async ({ allowStale, ...quoteArgs }) => {
      const quote = await trusted({ allowStale }).fetchBaseInUiQuote(quoteArgs);
      return { ...quote, live: liveInfo(quote.poolId) };
    }
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function toWsUrl(httpUrl: string): string {
  return httpUrl.replace(/^http/, "ws");
}

function requiredRpcUrl(value: string | undefined): string {
  if (!value) throw new Error("SOLANA_RPC_URL is required");
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
