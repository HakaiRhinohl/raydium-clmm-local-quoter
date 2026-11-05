import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { Connection } from "@solana/web3.js";

export const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see .env.example)`);
  return value;
};

export const benchConfig = () => ({
  rpcUrl: required("SOLANA_RPC_URL"),
  poolIds: required("RAYDIUM_POOL_IDS").split(",").map((id) => id.trim()).filter(Boolean),
  inputMint: required("INPUT_MINT"),
  outputMint: required("OUTPUT_MINT")
});

/** Reads `--name value`, falling back to a default. */
export const numberArg = (name: string, fallback: number): number => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? Number(process.argv[index + 1]) : fallback;
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const round = (value: number, digits = 2) => Number(value.toFixed(digits));

export function percentiles(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? NaN;
  return {
    n: sorted.length,
    p50: round(at(0.5), 3),
    p90: round(at(0.9), 3),
    p99: round(at(0.99), 3),
    max: round(sorted[sorted.length - 1] ?? NaN, 3)
  };
}

export const rpcHeaders = (): Record<string, string> | undefined =>
  process.env.SOLANA_RPC_TOKEN ? { "x-token": process.env.SOLANA_RPC_TOKEN } : undefined;

export type RpcCall = { method: string; ms: number; kb: number; status: number };

/** A Connection that logs each HTTP call it makes, including rate-limited ones the client retries. */
export function instrumentedConnection(rpcUrl: string): { connection: Connection; calls: RpcCall[] } {
  const calls: RpcCall[] = [];
  const countingFetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const start = performance.now();
    const response = await fetch(url, init);
    const bytes = (await response.clone().arrayBuffer()).byteLength;
    const { method } = JSON.parse(String(init?.body)) as { method: string };
    calls.push({ method, ms: performance.now() - start, kb: bytes / 1024, status: response.status });
    return response;
  };
  return { connection: new Connection(rpcUrl, { commitment: "confirmed", fetch: countingFetch, httpHeaders: rpcHeaders() }), calls };
}

export function writeResult(name: string, result: unknown): string {
  mkdirSync("data/bench", { recursive: true });
  const path = `data/bench/${name}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeFileSync(path, JSON.stringify(result, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2));
  return path;
}

/** RPC endpoint without its path or query, where paid providers keep API keys. */
export const rpcHost = (rpcUrl: string) => new URL(rpcUrl).host;
