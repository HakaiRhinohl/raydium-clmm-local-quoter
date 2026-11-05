import { PublicKey } from "@solana/web3.js";
import {
  getPdaExBitmapAccount,
  getPdaTickArrayAddress,
  PoolInfoLayout,
  SqrtPriceMath,
  TickArrayBitmapExtensionLayout,
  TickArrayLayout,
  TickUtils
} from "@raydium-io/raydium-sdk-v2";
import { Decimal } from "decimal.js";
import type { RaydiumClmmPoolSnapshot } from "../types.js";

/** How far the SDK loads tick arrays around the current tick when it builds a snapshot. */
const TICK_ARRAY_WINDOW = 7;

/** Snapshots are replaced, never mutated, so a quote always reads one coherent object. */
export function applyPoolAccount(snapshot: RaydiumClmmPoolSnapshot, data: Buffer): RaydiumClmmPoolSnapshot {
  // These decoded fields are public keys, while the snapshot holds richer versions of the same data.
  const { mintA: _a, mintB: _b, vaultA: _va, vaultB: _vb, ammConfig: _c, observationId: _o, creator: _cr, startTime: _s, ...dynamic } =
    PoolInfoLayout.decode(data);
  const price = SqrtPriceMath.sqrtPriceX64ToPrice(dynamic.sqrtPriceX64, dynamic.mintDecimalsA, dynamic.mintDecimalsB).toNumber();

  return {
    ...snapshot,
    poolInfo: { ...snapshot.poolInfo, price },
    computePoolInfo: { ...snapshot.computePoolInfo, ...dynamic, currentPrice: new Decimal(price) }
  };
}

export function applyTickArrayAccount(snapshot: RaydiumClmmPoolSnapshot, address: string, data: Buffer): RaydiumClmmPoolSnapshot {
  const decoded = TickArrayLayout.decode(data);
  const poolId = snapshot.poolInfo.id;
  return {
    ...snapshot,
    tickData: {
      ...snapshot.tickData,
      [poolId]: {
        ...snapshot.tickData[poolId],
        [decoded.startTickIndex]: { ...decoded, address: new PublicKey(address) }
      }
    }
  };
}

export function applyExBitmapAccount(snapshot: RaydiumClmmPoolSnapshot, data: Buffer): RaydiumClmmPoolSnapshot {
  return {
    ...snapshot,
    computePoolInfo: { ...snapshot.computePoolInfo, exBitmapInfo: TickArrayBitmapExtensionLayout.decode(data) }
  };
}

/** Drops tick arrays no longer followed: one left in place would keep answering with old liquidity. */
export function keepOnlyTickArrays(snapshot: RaydiumClmmPoolSnapshot, addresses: ReadonlySet<string>): RaydiumClmmPoolSnapshot {
  const poolId = snapshot.poolInfo.id;
  const kept = Object.entries(snapshot.tickData[poolId] ?? {}).filter(([, tickArray]) => addresses.has(tickArray.address.toBase58()));
  return { ...snapshot, tickData: { ...snapshot.tickData, [poolId]: Object.fromEntries(kept) } };
}

/** The tick arrays the SDK would load for this pool's current tick. */
export function desiredTickArrays(snapshot: RaydiumClmmPoolSnapshot): string[] {
  const pool = snapshot.computePoolInfo;
  const startIndex = TickUtils.getTickArrayStartIndexByTick(pool.tickCurrent, pool.tickSpacing);
  return TickUtils.getInitializedTickArrayInRange(pool.tickArrayBitmap, pool.exBitmapInfo, pool.tickSpacing, startIndex, TICK_ARRAY_WINDOW).map(
    (index) => getPdaTickArrayAddress(pool.programId, pool.id, index).publicKey.toBase58()
  );
}

export function exBitmapAddress(snapshot: RaydiumClmmPoolSnapshot): string {
  const pool = snapshot.computePoolInfo;
  return getPdaExBitmapAccount(pool.programId, pool.id).publicKey.toBase58();
}
