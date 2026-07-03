import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  platform: "node",
  clean: true,
  sourcemap: true,
  dts: false,
  // Playwright + jsdom are heavy native/dynamic deps; keep them external.
  external: ["playwright", "jsdom", "@mozilla/readability"],
  banner: { js: "#!/usr/bin/env node" },
});
