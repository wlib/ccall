// The page at every address: a room at /c/:room, and anywhere else, as the app's start, a new room, or for the app
// opened from its icon, the room this device was last in. Opening a room's link joins it. A new room is made here, as
// its link's fragment is its secret, which no server ever sees. A room opened without its fragment, as a ring opens
// it, gets it back from what this device kept when it was last in it

import { mount } from "bruh/browser"
import { randomId } from "../common/utils/index.mts"
import { keptSecret, lastRoom, newSecret, secretOf } from "./secret.mts"
import { App } from "./ui/app.tsx"

const id = location.pathname.match(/^\/c\/([\w-]{1,64})\/?$/)?.[1]

/** Opened from its icon on the home screen, whose address is always the start, it goes back to the same call */
const isApp =
  matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {})

if (!id) {
  const last = isApp && location.pathname !== "/new" ? lastRoom() : undefined
  location.replace(last ? `/c/${last}` : `/c/${randomId()}#${newSecret()}`)
} else {
  const secret = secretOf(location.hash) ?? keptSecret(id)
  // The address is the whole link again, to share or reload
  if (secret && location.hash !== `#${secret}`) history.replaceState(history.state, "", `#${secret}`)
  mount(document.body, () => (
    <App
      id={id}
      secret={secret}
    />
  ))
}
