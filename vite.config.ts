import { defineConfig } from "vite"
import { cloudflare } from "@cloudflare/vite-plugin"

export default defineConfig({
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: {
            c: new URL("./src/browser/c.html", import.meta.url).pathname
          }
        }
      }
    }
  },
  plugins: [cloudflare()]
})
