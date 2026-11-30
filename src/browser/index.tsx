// The page at every address: a room at /c/:room, a new room at /new, and at / or /c/ (the app's start) the last room
// opened here, if this device has its secret, or a new one. A new room is made here, as its link's fragment is its
// secret, which no server ever sees. A room opened without its fragment, as a ring opens it, gets it back from what
// this device kept when it joined

import { mount } from "bruh/browser"
import { randomId } from "../common/utils/index.mts"
import { keptSecret, newSecret, secretOf } from "./secret.mts"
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
  const last = location.pathname === "/new" ? undefined : remembered()
  location.replace(last && keptSecret(last) ? `/c/${last}` : `/c/${randomId()}#${newSecret()}`)
} else {
  remembered(id)
  const secret = secretOf(location.hash) ?? keptSecret(id)
  // The address is the whole link again, to copy or reload
  if (secret && location.hash !== `#${secret}`) history.replaceState(history.state, "", `#${secret}`)
  mount(document.body, () => (
    <App
      id={id}
      secret={secret}
    />
  ))
}
