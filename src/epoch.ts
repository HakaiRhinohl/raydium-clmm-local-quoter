import type { EpochInfo } from "@solana/web3.js";

const APPROX_MS_PER_SLOT = 400;
export const MIN_EPOCH_REFRESH_MS = 30_000;

export type EpochTracker = {
  /** The latest known epoch. Never waits on the network; starts a background refresh when one is due. */
  current: () => EpochInfo;
};

export type EpochTrackerArgs = {
  fetchEpochInfo: () => Promise<EpochInfo>;
  onRefreshError?: (error: unknown) => void;
  now?: () => number;
};

/**
 * The epoch only matters to quotes on tokens with a transfer fee, and it changes about every two days,
 * so a quote should never wait on the RPC for it. Each refresh waits half the estimated time left in
 * the epoch, which needs few calls and self-corrects when slots run slower than the estimate. Close to
 * the boundary it refreshes every MIN_EPOCH_REFRESH_MS, which bounds how late a rollover is noticed.
 *
 * Refreshes are triggered by quotes, so there is no timer to stop. The first quote after a long idle
 * period can therefore see an old epoch.
 */
export async function createEpochTracker(args: EpochTrackerArgs): Promise<EpochTracker> {
  const now = args.now ?? Date.now;
  let info = await args.fetchEpochInfo();
  let nextRefreshAt = refreshTime(info, now());
  let refreshing = false;

  const refresh = async (): Promise<void> => {
    refreshing = true;
    try {
      info = await args.fetchEpochInfo();
      nextRefreshAt = refreshTime(info, now());
    } catch (error) {
      nextRefreshAt = now() + MIN_EPOCH_REFRESH_MS;
      args.onRefreshError?.(error);
    } finally {
      refreshing = false;
    }
  };

  return {
    current: () => {
      if (!refreshing && now() >= nextRefreshAt) void refresh();
      return info;
    }
  };
}

function refreshTime(info: EpochInfo, nowMs: number): number {
  const msLeftInEpoch = (info.slotsInEpoch - info.slotIndex) * APPROX_MS_PER_SLOT;
  return nowMs + Math.max(MIN_EPOCH_REFRESH_MS, msLeftInEpoch / 2);
}
