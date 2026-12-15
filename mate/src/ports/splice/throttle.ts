import type { Clock } from "../../core/clock.ts";

/**
 * Splice's MCP server allows 60 tool calls a minute per account and answers the 61st with
 * "Too many requests" (an `isError` result, not an HTTP status). A song's search alone is ~4 calls
 * a slot, so a 19-slot song would blow straight through it. This keeps mate under the limit on its
 * own: at most `limit` calls start in any `windowMs`, in the order they asked. The limit is per
 * account, so another client (a second mate, the Splice app) can still use some of the minute —
 * which is why the adapter also backs off when Splice says stop (`saturate`).
 */
export class CallWindow {
  private stamps: number[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly clock: Clock,
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Resolves when this call may start. Rejects, without taking a turn, when `signal` aborts first. */
  acquire(signal?: AbortSignal): Promise<void> {
    const turn = this.chain.then(() => this.take(signal));
    // One caller's abort must not stall the queue behind it.
    this.chain = turn.catch(() => {});
    return turn;
  }

  /** Splice said stop: treat the window as full from now, so nothing else is sent until it has passed. */
  saturate(): void {
    const now = this.clock.now();
    this.stamps = Array.from({ length: this.limit }, () => now);
  }

  private async take(signal?: AbortSignal): Promise<void> {
    for (;;) {
      if (signal?.aborted) throw new Error("aborted");
      const now = this.clock.now();
      while (this.stamps.length && this.stamps[0]! <= now - this.windowMs) this.stamps.shift();
      if (this.stamps.length < this.limit) {
        this.stamps.push(now);
        return;
      }
      await sleep(this.clock, this.stamps[0]! + this.windowMs - now, signal);
    }
  }
}

function sleep(clock: Clock, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clock.clearTimeout(handle);
      reject(new Error("aborted"));
    };
    const handle = clock.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Splice's answer to a call over its per-minute limit. */
export function isRateLimited(err: unknown): boolean {
  return /too many requests/i.test(err instanceof Error ? err.message : String(err));
}

/** A Splice call refused for the per-minute limit even after backing off. */
export class SpliceRateLimitedError extends Error {
  readonly rateLimited = true;
  constructor(tool: string) {
    super(`Splice rate-limited ${tool} (60 calls a minute per account); try again in a minute`);
  }
}
