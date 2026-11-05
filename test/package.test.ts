import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const run = (file: string, args: string[]) => execFileSync(file, args, { cwd: root, encoding: "utf8", stdio: "pipe" });

before(() => {
  run("npx", ["tsc", "-p", "tsconfig.build.json"]);
});

test("every path package.json publishes exists after a build", () => {
  const paths = [pkg.main, pkg.types, pkg.exports["."].import, pkg.exports["."].types, pkg.bin["raydium-clmm-quote"]];
  for (const path of paths) assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path);
});

test("the built package imports under plain Node, without tsx", () => {
  const output = run("node", [
    "--input-type=module",
    "-e",
    "const m = await import('raydium-clmm-local-quoter'); console.log(typeof m.createRaydiumClmmQuoteProvider)"
  ]);
  assert.match(output, /function/);
});

test("the built CLI runs", () => {
  assert.match(run("node", ["dist/cli.js", "--help"]), /Raydium CLMM local quoter/);
});
