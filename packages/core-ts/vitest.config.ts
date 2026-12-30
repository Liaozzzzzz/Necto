import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    // The direct peer resume test waits for a 1s FileDone timeout and then
    // decrypts several MB; slower Windows runners can exceed the 5s default.
    testTimeout: 15_000,
  },
});
