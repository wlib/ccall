// The page at every address: a room at /c/:room, and at / or /c/ (the app's start) the last room opened here, or a
// new one

import { mount } from "bruh/browser"
import { App } from "./ui/app.tsx"

const LAST = "ccall-last-room"

const remembered = (set?: string) => {
  try {
    if (set === undefined) return localStorage.getItem(LAST) ?? undefined
    localStorage.setItem(LAST, set)
  } catch {}
}

const id = location.pathname.match(/^\/c\/([\w-]{1,64})\/?$/)?.[1]

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {})

if (!id) {
  const last = remembered()
  if (last) location.replace(`/c/${last}`)
  else if (navigator.onLine) location.replace("/new")
  else document.body.textContent = "A new room needs a connection."
} else {
  remembered(id)
  mount(document.body, () => <App id={id} />)
}
