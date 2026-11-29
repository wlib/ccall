import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:workers": new URL("./test/cloudflare-workers.mts", import.meta.url).pathname
    }
  },
  test: {
    include: ["test/**/*.test.mts"],
    setupFiles: ["test/setup.mts"],
    environment: "node"
  }
})
