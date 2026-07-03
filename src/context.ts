import type { Config } from "./config/schema.js";
import { ModelRouter } from "./models/router.js";
import { BrowserManager } from "./browser/manager.js";
import { ScrapingRegistry } from "./scraping/registry.js";
import { InteractionRegistry } from "./interaction/registry.js";
import { SecretsRegistry } from "./secrets/registry.js";
import { SolverRegistry } from "./solvers/registry.js";
import { PolicyGuard } from "./policy/guard.js";

/**
 * The AgentContext is the dependency container shared by every tool and by the
 * orchestration loop. Constructing it wires all registries from config. Tools
 * receive it and never reach for globals — which keeps the whole system easy to
 * instantiate in tests with a mock config.
 */
export class AgentContext {
  readonly config: Config;
  readonly models: ModelRouter;
  readonly browser: BrowserManager;
  readonly scraping: ScrapingRegistry;
  readonly interaction: InteractionRegistry;
  readonly secrets: SecretsRegistry;
  readonly solvers: SolverRegistry;
  readonly policy: PolicyGuard;

  constructor(config: Config) {
    this.config = config;
    this.models = new ModelRouter(config);
    this.browser = new BrowserManager(config);
    this.scraping = new ScrapingRegistry();
    this.interaction = new InteractionRegistry();
    this.secrets = new SecretsRegistry(config);
    this.solvers = new SolverRegistry(config);
    this.policy = new PolicyGuard(config);
  }

  /** Machine-readable snapshot of everything this agent can currently do. */
  capabilities() {
    return {
      models: this.models.listSpecs().map((s) => ({ id: s.id, provider: s.provider, model: s.model, supportsVision: s.supportsVision, qualityHint: s.qualityHint })),
      routes: this.config.models.routes,
      browserProvider: this.config.browser.provider,
      scrapingStrategies: this.scraping.list(),
      interactionStrategies: this.interaction.list(),
      secretProviders: this.secrets.list(),
      solvers: this.solvers.list(),
      defaults: this.config.strategies,
      policy: {
        respectRobotsTxt: this.config.policy.respectRobotsTxt,
        perHostRpm: this.config.policy.perHostRpm,
        requireAuthorizationFlag: this.config.policy.requireAuthorizationFlag,
        allowAutofill: this.config.secrets.allowAutofill,
      },
      orchestration: this.config.orchestration,
    };
  }

  async shutdown() {
    await this.browser.shutdown();
  }
}
