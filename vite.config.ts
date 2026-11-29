import { defineConfig } from "vite"
import { cloudflare } from "@cloudflare/vite-plugin"
import { bruhJSX, bruhManifest } from "vite-plugin-bruh"

// Of vite-plugin-bruh, only JSX and the release manifest: ccall's one page is static HTML, so there's nothing to
// prerender, and the plugin's prerendering starts a second Vite server, which the Cloudflare plugin's environments
// would be loaded into again
export default defineConfig({
  oxc: {
    jsx: { importSource: "bruh/browser" }
  },
  environments: {
    client: {
      build: {
        sourcemap: true,
        rolldownOptions: {
          input: {
            sw: new URL("./src/sw/index.mts", import.meta.url).pathname,
            c: new URL("./src/browser/c.html", import.meta.url).pathname
          },
          output: {
            // The service worker is at a path that never changes, as its registration names it
            entryFileNames: chunk => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js")
          }
        }
      }
    }
  },
  plugins: [bruhJSX(), bruhManifest({ release: new Date().toISOString() }), cloudflare()]
})
