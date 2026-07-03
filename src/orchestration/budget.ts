import { AgentError } from "../util/errors.js";

/**
 * Shared, run-wide budget. Passed down into sub-agents so an entire task tree
 * respects one set of caps (steps, sub-agent count, wall-clock, tokens). This
 * is the guardrail against runaway fan-out, infinite loops, and cost blowouts.
 */
export class RunBudget {
  private steps = 0;
  private subAgents = 0;
  private tokens = 0;
  private deadline: number;

  constructor(
    private maxSteps: number,
    private maxSubAgents: number,
    runBudgetMs: number,
    startedAt: number,
    private maxTokens = 0,
  ) {
    this.deadline = startedAt + runBudgetMs;
  }

  tickStep() {
    if (this.steps >= this.maxSteps) throw new AgentError("agent_step_limit", `Exceeded max steps (${this.maxSteps})`);
    this.steps += 1;
    this.checkTime();
  }

  reserveSubAgents(n: number) {
    if (this.subAgents + n > this.maxSubAgents) {
      throw new AgentError("agent_step_limit", `Exceeded max sub-agents (${this.maxSubAgents})`);
    }
    this.subAgents += n;
  }

  /** Record model token usage; throws budget_exhausted once the cap is passed. */
  addTokens(n: number) {
    this.tokens += n;
    if (this.maxTokens > 0 && this.tokens > this.maxTokens) {
      throw new AgentError("budget_exhausted", `Exceeded token budget (${this.maxTokens})`, { details: { tokens: this.tokens } });
    }
  }

  checkTime() {
    if (Date.now() > this.deadline) throw new AgentError("timeout", "Run budget (wall-clock) exhausted");
  }

  msRemaining(): number {
    return Math.max(0, this.deadline - Date.now());
  }

  snapshot() {
    return { steps: this.steps, subAgents: this.subAgents, tokens: this.tokens, msRemaining: this.msRemaining() };
  }
}
