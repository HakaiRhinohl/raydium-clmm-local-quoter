import { Decimal } from "decimal.js";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export function toBaseUnits(amountUi: Decimal.Value, decimals: number): bigint {
  const scaled = new Decimal(amountUi).mul(new Decimal(10).pow(decimals)).floor();
  return BigInt(scaled.toFixed(0));
}

export function fromBaseUnits(amountRaw: bigint, decimals: number): Decimal {
  return new Decimal(amountRaw.toString()).div(new Decimal(10).pow(decimals));
}

export function formatDecimal(value: Decimal, decimalPlaces = 10): string {
  return value.toFixed(decimalPlaces).replace(/\.?0+$/, "");
}
