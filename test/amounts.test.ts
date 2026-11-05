import assert from "node:assert/strict";
import { test } from "node:test";
import { Decimal } from "decimal.js";
import { formatDecimal, fromBaseUnits, toBaseUnits } from "../src/amounts.js";

test("toBaseUnits floors to whole raw units", () => {
  assert.equal(toBaseUnits("25", 6), 25_000_000n);
  assert.equal(toBaseUnits("0.0000019", 6), 1n);
});

test("scaled UI amounts convert in both directions", () => {
  assert.equal(toBaseUnits("1", 8, "1.25"), 80_000_000n);
  assert.equal(fromBaseUnits(80_000_000n, 8, "1.25").toString(), "1");
});

test("fromBaseUnits truncates to the mint's decimals", () => {
  assert.equal(fromBaseUnits(3n, 2, "1.999").toString(), "0.05");
});

test("formatDecimal trims trailing zeros without touching integers", () => {
  assert.equal(formatDecimal(new Decimal("100"), 0), "100");
  assert.equal(formatDecimal(new Decimal("100"), 4), "100");
  assert.equal(formatDecimal(new Decimal("1.50"), 4), "1.5");
  assert.equal(formatDecimal(new Decimal("0"), 4), "0");
});
