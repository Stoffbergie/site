import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";
import { browserScripts } from "./vite.browser";

export default defineConfig({
  plugins: process.env.VITEST ? [] : [browserScripts(), cloudflare()],
  server: { host: "0.0.0.0", port: 8787, allowedHosts: true },
  test: {
    include: process.env.SITE_FAULTS ? ["tests/faults/**/*.test.ts"] : ["tests/e2e/**/*.test.ts", "tests/nav/**/*.test.ts", "tests/properties/**/*.test.ts"],
    sequence: { concurrent: Boolean(process.env.SITE_FAULTS) },
    globalSetup: ["tests/setup/worker.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 180_000,
    restoreMocks: true
  },
  fmt: { printWidth: 200, trailingComma: "none", ignorePatterns: ["cli/**"] },
  lint: { ignorePatterns: ["cli/**"], options: { typeAware: true, typeCheck: true } },
  staged: { "*": "vp check --fix" }
});
