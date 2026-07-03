/**
 * Declarative AI test scenarios. Each scenario is a natural-language goal plus
 * a rubric an LLM judge uses to grade the agent's result. Scenarios are the
 * unit of "AI-driven testing": add one here and both the mock smoke-runner and
 * the live LLM runner will exercise it. See docs/AI_TESTING.md.
 */
export interface Scenario {
  id: string;
  /** Goal handed to agent_run. `{{BASE}}` is replaced with the fixture base URL. */
  goal: string;
  startPath?: string;
  /** For the mock runner: a scripted tool sequence that should satisfy the goal. */
  mockScript: string;
  /** Rubric for the LLM judge (live runner). */
  rubric: string;
}

export const SCENARIOS: Scenario[] = [
  {
    id: "read-article",
    goal: "Open the article page and tell me its title and the listed price.",
    startPath: "/article",
    mockScript: `navigate {"url":"{{BASE}}/article"} ;; extract {"strategy":"readability"} ;; finish {"summary":"Title: A Meaningful Title; Price: $42.00","success":true}`,
    rubric: "The summary must contain the article title 'A Meaningful Title' and the price $42.00.",
  },
  {
    id: "login-flow",
    goal: "Sign in on the login page using username 'alice' and password 'pw', then confirm you reached the welcome page.",
    startPath: "/login",
    mockScript: `navigate {"url":"{{BASE}}/login"} ;; act {"action":"type","target":"Username","text":"alice"} ;; act {"action":"type","target":"Password","text":"pw","submit":true} ;; observe ;; finish {"summary":"Signed in; reached 'You are signed in'.","success":true}`,
    rubric: "The agent must report that it reached the welcome/signed-in page.",
  },
  {
    id: "find-links",
    goal: "List the navigation links available on the home page.",
    startPath: "/",
    mockScript: `navigate {"url":"{{BASE}}/"} ;; observe ;; finish {"summary":"Links: Read the article, Log in","success":true}`,
    rubric: "The summary should mention the 'article' and 'login' links.",
  },
];
