import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";

/** A local stand-in for a Solana RPC WebSocket, which tests can make misbehave on demand. */
export class FakeRpcWs {
  private readonly server: WebSocketServer;
  private nextSubscription = 1;
  private readonly accountSubs = new Map<number, { address: string; socket: WebSocket }>();
  private readonly slotSubs = new Map<number, WebSocket>();
  private slotTicker: NodeJS.Timeout | undefined;
  slot = 1000;
  connections = 0;
  lastHandshakeHeaders: Record<string, string | string[] | undefined> = {};
  unsubscribed: string[] = [];
  /** Lets a test react the moment a client subscribes to an account. */
  onAccountSubscribe?: (address: string) => void;

  private constructor(server: WebSocketServer) {
    this.server = server;
    server.on("connection", (socket, request) => {
      this.connections++;
      this.lastHandshakeHeaders = request.headers;
      socket.on("message", (raw) => this.onRequest(socket, raw.toString()));
      socket.on("close", () => {
        for (const [id, sub] of this.accountSubs) if (sub.socket === socket) this.accountSubs.delete(id);
        for (const [id, sub] of this.slotSubs) if (sub === socket) this.slotSubs.delete(id);
      });
    });
    this.startSlots();
  }

  static start(): Promise<FakeRpcWs> {
    return new Promise((resolve) => {
      const server: WebSocketServer = new WebSocketServer({ host: "127.0.0.1", port: 0 }, () => resolve(new FakeRpcWs(server)));
    });
  }

  get url(): string {
    return `ws://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  subscribedAccounts(): string[] {
    return [...this.accountSubs.values()].map((sub) => sub.address);
  }

  pushAccount(address: string, data: Buffer, slot: number): void {
    for (const [subscription, sub] of this.accountSubs) {
      if (sub.address !== address) continue;
      sub.socket.send(
        JSON.stringify({
          jsonrpc: "2.0",
          method: "accountNotification",
          params: { subscription, result: { context: { slot }, value: { data: [data.toString("base64"), "base64"] } } }
        })
      );
    }
  }

  startSlots(): void {
    this.stopSlots();
    this.slotTicker = setInterval(() => {
      this.slot++;
      for (const [subscription, socket] of this.slotSubs) {
        socket.send(JSON.stringify({ jsonrpc: "2.0", method: "slotNotification", params: { subscription, result: { slot: this.slot } } }));
      }
    }, 20);
  }

  stopSlots(): void {
    clearInterval(this.slotTicker);
  }

  dropClients(): void {
    for (const client of this.server.clients) client.terminate();
  }

  close(): Promise<void> {
    this.stopSlots();
    this.dropClients();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private onRequest(socket: WebSocket, text: string): void {
    const { id, method, params } = JSON.parse(text) as { id: number; method: string; params: unknown[] };
    const reply = (result: unknown) => socket.send(JSON.stringify({ jsonrpc: "2.0", id, result }));

    if (method === "slotSubscribe") {
      const subscription = this.nextSubscription++;
      this.slotSubs.set(subscription, socket);
      reply(subscription);
    } else if (method === "accountSubscribe") {
      const subscription = this.nextSubscription++;
      const address = params[0] as string;
      this.accountSubs.set(subscription, { address, socket });
      reply(subscription);
      this.onAccountSubscribe?.(address);
    } else if (method === "accountUnsubscribe") {
      const subscription = params[0] as number;
      const sub = this.accountSubs.get(subscription);
      if (sub) this.unsubscribed.push(sub.address);
      this.accountSubs.delete(subscription);
      reply(true);
    } else {
      socket.send(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
    }
  }
}
