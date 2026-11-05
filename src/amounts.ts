import { Decimal } from "decimal.js";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/**
 * Converts a UI amount to raw base units. `uiMultiplier` is the Token-2022
 * scaled-UI multiplier of the mint (1 for ordinary tokens).
 */
export function toBaseUnits(amountUi: Decimal.Value, decimals: number, uiMultiplier: Decimal.Value = 1): bigint {
  const scaled = new Decimal(amountUi).mul(new Decimal(10).pow(decimals)).div(uiMultiplier).floor();
  return BigInt(scaled.toFixed(0));
}

/** Converts raw base units to a UI amount, truncated to the mint's decimals like Token-2022 does. */
export function fromBaseUnits(amountRaw: bigint, decimals: number, uiMultiplier: Decimal.Value = 1): Decimal {
  return new Decimal(amountRaw.toString())
    .mul(uiMultiplier)
    .div(new Decimal(10).pow(decimals))
    .toDecimalPlaces(decimals, Decimal.ROUND_DOWN);
}

export function formatDecimal(value: Decimal, decimalPlaces = 10): string {
  const fixed = value.toFixed(decimalPlaces);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
}
