import { defineConfig } from "vite"
import { bruhJSX } from "vite-plugin-bruh"

// The screenshot harness (harness.html), built apart from the app, so nothing of it ships: `npx vite build --config
// test/ui/vite.config.ts --outDir <scratch>`, then `npx vite preview` of the same
export default defineConfig({
  root: new URL(".", import.meta.url).pathname,
  oxc: {
    jsx: { importSource: "bruh/browser" }
  },
  build: {
    emptyOutDir: true,
    rolldownOptions: {
      input: new URL("./harness.html", import.meta.url).pathname
    }
  },
  plugins: [bruhJSX()]
})
