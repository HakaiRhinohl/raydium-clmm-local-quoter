import WebSocket from "ws";

const REQUEST_TIMEOUT_MS = 10_000;

export type StreamHandlers = {
  onAccount: (address: string, data: Buffer, slot: number) => void;
  onSlot: (slot: number) => void;
  /** Called once, whatever ends the connection. Not called after close(). */
  onClose: (reason: string) => void;
};

type Pending = {
  resolve: (result: number) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  onResult?: (result: number) => void;
};

/**
 * One Solana JSON-RPC WebSocket connection. It deliberately does not reconnect: anything missed while
 * disconnected requires a full resync, which is the owner's decision.
 */
export class AccountStream {
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<number, Pending>();
  private readonly addressBySubscription = new Map<number, string>();
  private readonly subscriptionByAddress = new Map<string, number>();

  private constructor(
    private readonly socket: WebSocket,
    private readonly commitment: string,
    private readonly handlers: StreamHandlers
  ) {
    socket.on("message", (raw: WebSocket.RawData) => this.onMessage(raw.toString()));
    socket.on("close", (code: number) => this.finish(`socket closed (${code})`));
    socket.on("error", (error: Error) => this.finish(`socket error: ${error.message}`));
  }

  static open(wsUrl: string, commitment: string, handlers: StreamHandlers, headers?: Record<string, string>): Promise<AccountStream> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl, { handshakeTimeout: REQUEST_TIMEOUT_MS, headers });
      const onError = (error: Error) => reject(new Error(`WebSocket connection failed: ${error.message}`));
      socket.once("error", onError);
      socket.once("open", () => {
        socket.off("error", onError);
        resolve(new AccountStream(socket, commitment, handlers));
      });
    });
  }

  async subscribeAccount(address: string): Promise<void> {
    if (this.subscriptionByAddress.has(address)) return;
    // Registered as the reply is handled, not after an await: a notification can follow the reply in
    // the same socket read, before any awaiting code gets to run, and it would be lost.
    await this.request("accountSubscribe", [address, { encoding: "base64", commitment: this.commitment }], (subscription) => {
      this.addressBySubscription.set(subscription, address);
      this.subscriptionByAddress.set(address, subscription);
    });
  }

  async unsubscribeAccount(address: string): Promise<void> {
    const subscription = this.subscriptionByAddress.get(address);
    if (subscription === undefined) return;
    this.subscriptionByAddress.delete(address);
    this.addressBySubscription.delete(subscription);
    await this.request("accountUnsubscribe", [subscription]);
  }

  async subscribeSlots(): Promise<void> {
    await this.request("slotSubscribe", []);
  }

  close(): void {
    this.closed = true;
    this.rejectPending(new Error("Stream closed"));
    this.socket.removeAllListeners();
    this.socket.on("error", () => {}); // Closing a connecting socket emits an error nobody needs.
    this.socket.terminate();
  }

  private request(method: string, params: unknown[], onResult?: (result: number) => void): Promise<number> {
    if (this.closed) return Promise.reject(new Error("Stream closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer, onResult });
      this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });
  }

  private onMessage(text: string): void {
    const message = JSON.parse(text) as {
      id?: number;
      result?: number;
      error?: { message: string };
      method?: string;
      params?: {
        subscription: number;
        result: { slot?: number; context?: { slot: number }; value?: { data: [string, string] } };
      };
    };

    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new Error(message.error.message));
      } else {
        pending.onResult?.(message.result as number);
        pending.resolve(message.result as number);
      }
      return;
    }

    if (message.method === "slotNotification" && message.params?.result.slot !== undefined) {
      this.handlers.onSlot(message.params.result.slot);
    } else if (message.method === "accountNotification" && message.params) {
      const address = this.addressBySubscription.get(message.params.subscription);
      const { value, context } = message.params.result;
      if (address && value && context) this.handlers.onAccount(address, Buffer.from(value.data[0], "base64"), context.slot);
    }
  }

  private finish(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(new Error(reason));
    this.socket.removeAllListeners();
    this.socket.on("error", () => {});
    this.socket.terminate();
    this.handlers.onClose(reason);
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
