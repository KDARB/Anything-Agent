import type { Config } from "../config/schema.js";

/** A single interactive element surfaced to the agent/interaction layer. */
export interface PageElement {
  /** Stable ref the interaction layer uses to target this element. */
  ref: string;
  role: string;
  name: string;
  tag: string;
  /** True when the element is a text input / editable. */
  editable?: boolean;
  value?: string;
  /** CSS selector resolving to this element (best-effort). */
  selector?: string;
}

export interface PageState {
  url: string;
  title: string;
  /** Compact, agent-friendly list of actionable elements. */
  elements: PageElement[];
  /** Whether a captcha/challenge appears to be present. */
  challengeDetected: boolean;
}

/** Details about a detected challenge, used to drive a solver. */
export interface ChallengeInfo {
  present: boolean;
  /** Normalized type: "recaptcha_v2" | "recaptcha_v3" | "hcaptcha" | "turnstile" | "unknown". */
  type: string;
  /** The widget sitekey most solving services require, when discoverable. */
  sitekey?: string;
  /** Page URL the challenge is on. */
  url: string;
}

export interface ActResult {
  ok: boolean;
  detail: string;
  /** New URL if navigation occurred. */
  url?: string;
}

/**
 * A live browser session. Implemented by each BrowserProvider (Playwright,
 * Cloudflare Browser Rendering, remote CDP, ...). Kept intentionally small and
 * imperative so any headless-browser backend can satisfy it.
 */
export interface BrowserSession {
  readonly id: string;
  goto(url: string): Promise<PageState>;
  state(): Promise<PageState>;
  html(): Promise<string>;
  /** Full-page or viewport screenshot as base64 PNG. */
  screenshot(opts?: { fullPage?: boolean }): Promise<string>;
  /** Accessibility tree as a JSON-serializable object. */
  accessibilityTree(): Promise<unknown>;
  /** Identify a challenge on the page (type + sitekey) to drive a solver. */
  challengeInfo(): Promise<ChallengeInfo>;
  click(ref: string): Promise<ActResult>;
  type(ref: string, text: string, opts?: { secret?: boolean; submit?: boolean }): Promise<ActResult>;
  selectOption(ref: string, value: string): Promise<ActResult>;
  scroll(direction: "up" | "down", amount?: number): Promise<ActResult>;
  waitForLoad(): Promise<void>;
  /** Evaluate a function in page context (used by strategies). */
  evaluate<T>(fn: string): Promise<T>;
  /** Persist cookies/localStorage (Playwright storageState) to a file. */
  saveState(path: string): Promise<void>;
  /** Profile name this session is bound to, if any. */
  readonly profile?: string;
  close(): Promise<void>;
  lastActiveAt(): number;
}

export interface CreateSessionOptions {
  /** Named profile: restores storageState from disk on open, enables saveState. */
  profile?: string;
  /** Absolute path to a storageState JSON to restore (managed by BrowserManager). */
  storageStatePath?: string;
}

export interface BrowserProvider {
  readonly kind: string;
  createSession(config: Config, opts?: CreateSessionOptions): Promise<BrowserSession>;
  /** Release any provider-wide resources (browser process, pool, ...). */
  shutdown(): Promise<void>;
}
