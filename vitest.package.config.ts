import { defineConfig } from "vitest/config";

/** Shared by every package whose tests are plain `src/**\/*.test.ts` in Node. */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
