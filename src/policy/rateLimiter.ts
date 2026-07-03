/**
 * Per-host sliding-window rate limiter. Keeps the agent polite and avoids
 * hammering a target — a basic requirement of responsible automation.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private perHostRpm: number) {}

  /** Returns ms to wait before the next request to `host` is allowed (0 if now). */
  msUntilAllowed(host: string): number {
    const now = Date.now();
    const windowStart = now - 60_000;
    const arr = (this.hits.get(host) ?? []).filter((t) => t > windowStart);
    this.hits.set(host, arr);
    if (arr.length < this.perHostRpm) return 0;
    const oldest = arr[0]!;
    return Math.max(0, oldest + 60_000 - now);
  }

  record(host: string) {
    const arr = this.hits.get(host) ?? [];
    arr.push(Date.now());
    this.hits.set(host, arr);
  }
}
