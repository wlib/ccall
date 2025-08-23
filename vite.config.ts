import { defineConfig, Plugin } from "vite"
import { cloudflare } from "@cloudflare/vite-plugin"

const serviceWorker = (): Plugin => {
  return {
    name: "service-worker",
    enforce: "post",
    renderChunk: (code, chunk, options) => {
      if (chunk.name === "sw") {
        chunk.fileName = "sw.js"
      }
    }
  }
}

export default defineConfig({
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: {
            sw: new URL("./src/sw/index.ts", import.meta.url).pathname,
            c: new URL("./src/browser/c.html", import.meta.url).pathname
          }
        }
      }
    }
  },
  plugins: [serviceWorker(), cloudflare()]
})
