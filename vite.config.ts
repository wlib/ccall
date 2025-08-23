import { defineConfig } from "vite"
import { cloudflare } from "@cloudflare/vite-plugin"

export default defineConfig({
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: {
            sw: new URL("./src/sw/index.ts", import.meta.url).pathname,
            c: new URL("./src/browser/c.html", import.meta.url).pathname
          },
          output: {
            entryFileNames: chunkInfo => {
              if (chunkInfo.name === "c") return "src/browser/c.html"

              return chunkInfo.name + ".js"
            }
          }
        }
      }
    }
  },
  plugins: [cloudflare()]
})
