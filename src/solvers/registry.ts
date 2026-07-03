import type { CaptchaSolver, SolveResult } from "./types.js";
import type { BrowserSession } from "../browser/types.js";
import type { Config } from "../config/schema.js";
import { ManualSolver } from "./providers/manual.js";
import { ExternalSolver } from "./providers/external.js";
import { logger } from "../util/logger.js";

/**
 * Solver chain. Tries configured solvers in order until one clears the
 * challenge. Add solvers by implementing CaptchaSolver and registering here.
 */
export class SolverRegistry {
  private available = new Map<string, CaptchaSolver>();
  private order: string[];
  private timeoutMs: number;

  constructor(config: Config) {
    for (const s of [new ManualSolver(), new ExternalSolver()]) this.available.set(s.kind, s);
    this.order = config.solvers.providers;
    this.timeoutMs = config.solvers.timeoutMs;
  }

  register(s: CaptchaSolver) {
    this.available.set(s.kind, s);
  }

  async solve(session: BrowserSession, challengeType?: string): Promise<SolveResult> {
    const chain = this.order.map((k) => this.available.get(k)).filter((s): s is CaptchaSolver => !!s);
    const challenge = await session.challengeInfo().catch(() => undefined);
    let last: SolveResult = { solved: false, provider: "none", detail: "no solver configured" };
    for (const solver of chain) {
      try {
        last = await solver.solve({ session, challengeType: challengeType ?? challenge?.type, challenge, timeoutMs: this.timeoutMs });
        if (last.solved) return last;
      } catch (e) {
        logger.warn("solver failed, trying next", { provider: solver.kind, error: (e as Error).message });
        last = { solved: false, provider: solver.kind, detail: (e as Error).message };
      }
    }
    return last;
  }

  list(): string[] {
    return [...this.available.keys()];
  }
}
