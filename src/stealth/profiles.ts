/**
 * Stealth / fingerprint profiles.
 *
 * RESPONSIBLE USE — READ THIS.
 * These profiles exist so legitimate automation (your own QA sites, accounts
 * you own, authorized testing) isn't broken by naive `navigator.webdriver`
 * checks and default headless fingerprints. That is a normal, defensible need.
 *
 * What is intentionally NOT here: turnkey, large-scale anti-detection evasion
 * designed to defeat a site's security controls or hide abusive traffic. If you
 * need to operate against a target, get authorization. The interface below is
 * pluggable so an authorized operator can supply their own profile — the
 * project ships only conservative defaults.
 */

export interface StealthProfile {
  name: string;
  description: string;
  userAgent?: string;
  /** Passed to browser.newContext (locale, timezone, etc.). */
  contextOptions: Record<string, unknown>;
  /** JS run before any page script. Kept minimal and non-abusive. */
  initScripts: string[];
}

const NONE: StealthProfile = {
  name: "none",
  description: "No modifications. Fully transparent automation (recommended default).",
  contextOptions: {},
  initScripts: [],
};

/**
 * "basic" — the common, minimal hardening used in legitimate browser testing:
 * a realistic UA/locale and hiding the automation flag that naive scripts trip
 * over. Nothing here forges a specific real user or defeats a security system.
 */
const BASIC: StealthProfile = {
  name: "basic",
  description: "Realistic UA + locale and removal of the obvious webdriver flag. For authorized testing of sites that break under default headless.",
  userAgent:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  contextOptions: {
    locale: "en-US",
    timezoneId: "America/New_York",
  },
  initScripts: [
    // Hide the single most common headless tell. Deliberately conservative.
    `Object.defineProperty(navigator, 'webdriver', { get: () => undefined });`,
  ],
};

const PROFILES: Record<string, StealthProfile> = { none: NONE, basic: BASIC };

export function getStealthProfile(name: string): StealthProfile {
  return PROFILES[name] ?? NONE;
}

export function registerStealthProfile(profile: StealthProfile) {
  PROFILES[profile.name] = profile;
}

export function listStealthProfiles(): { name: string; description: string }[] {
  return Object.values(PROFILES).map((p) => ({ name: p.name, description: p.description }));
}
