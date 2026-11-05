import assert from "node:assert/strict";
import { test } from "node:test";
import { activeUiMultiplier, parseScaledUiConfig } from "../src/mint-scaling.js";

const parsedMint = (extensions: unknown[]) => ({ parsed: { info: { extensions } } });
const scaled = {
  extension: "scaledUiAmountConfig",
  state: { multiplier: "1.1", newMultiplier: "1.2", newMultiplierEffectiveTimestamp: 1000 }
};

test("the multiplier switches exactly at the effective timestamp", () => {
  const config = parseScaledUiConfig("mint", parsedMint([scaled]));
  assert.equal(activeUiMultiplier(config, 999_999), "1.1");
  assert.equal(activeUiMultiplier(config, 1_000_000), "1.2");
});

test("a mint without the extension has multiplier 1", () => {
  const config = parseScaledUiConfig("mint", parsedMint([{ extension: "metadataPointer" }]));
  assert.equal(config, undefined);
  assert.equal(activeUiMultiplier(config, Date.now()), "1");
});

test("fails closed when the RPC cannot show the extensions", () => {
  assert.throws(() => parseScaledUiConfig("mint", Buffer.alloc(82)), /parsed mint data/);
  assert.throws(() => parseScaledUiConfig("mint", null), /parsed mint data/);
  assert.throws(() => parseScaledUiConfig("mint", parsedMint([{ extension: "unparseableExtension" }])), /could not parse/);
});
