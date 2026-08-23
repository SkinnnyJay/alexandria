import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.tsx", "src/**/*.test.ts"],
    testTimeout: 30000,
  },
});
