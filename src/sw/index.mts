// The service worker: the one page kept for offline, so the app opens without a network to a page that says the room
// needs one, and rings shown as notifications that open the room they came from. A ring's address is the room's
// without its secret, which the page gets back from what the device kept

import { shell } from "bruh/sw"
import type { NotificationData } from "../common/notifications.mts"

declare const self: ServiceWorkerGlobalScope
const {
  caches,
  clients,
  location: { origin }
} = self

/** Every address of the app is this one page, kept under this path */
const PAGE = "/c/"

const BRAND = new Set([
  "/favicon.ico",
  "/favicon-96x96.png",
  "/apple-touch-icon.png",
  "/ccall.webmanifest",
  "/web-app-manifest-192x192.png",
  "/web-app-manifest-512x512.png"
])

const sw = shell(
  {
    cache: () => caches.open("ccall-v1"),
    fetch: (input, init) => fetch(input, init),
    clients,
    origin,
    deadline: 60_000
  },
  {
    pageOf: () => PAGE,
    isPage: pathname => pathname === PAGE,
    isBrand: pathname => BRAND.has(pathname)
  }
)

self.addEventListener("install", event =>
  event.waitUntil(
    sw
      .revalidate(PAGE)
      .catch(() => {})
      .then(() => self.skipWaiting())
  )
)
self.addEventListener("activate", event => event.waitUntil(clients.claim()))

self.addEventListener(
  "fetch",
  sw.fetchHandler({
    classify: request => {
      const url = new URL(request.url)
      if (request.method !== "GET" || url.origin !== origin) return "live"
      // The start page (which reopens the last room), a new room, and rooms; the room's own routes go to the Worker
      if (request.mode === "navigate")
        return url.pathname === "/" || url.pathname === "/new" || /^\/c\/[\w-]*\/?$/.test(url.pathname)
          ? "page"
          : "live"
      return url.pathname.startsWith("/assets/")
        ? "hashed"
        : BRAND.has(url.pathname)
          ? "brand"
          : "live"
    }
  })
)

// A push is always shown: a browser that's shown nothing for one may stop delivering them
self.addEventListener("push", event => {
  let data: Partial<NotificationData> = {}
  try {
    data = Object(event.data?.json())
  } catch {}
  const { title = "ccall", body = "Someone is calling", url = "/", tag } = data
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      data: { url },
      icon: "/web-app-manifest-192x192.png",
      requireInteraction: true
    })
  )
})

self.addEventListener("notificationclick", event => {
  event.notification.close()
  const given = new URL(Object(event.notification.data).url ?? "/", origin)
  const url = given.origin === origin ? given.href : `${origin}/`
  event.waitUntil(
    (async () => {
      const windows = await clients.matchAll({ type: "window", includeUncontrolled: true })
      // A room open already has its secret in its fragment, which the ring's address can't have
      const open = windows.find(client => client.url.replace(/#.*$/, "") === url)
      if (open) return void (await open.focus())
      await clients.openWindow(url)
    })()
  )
})
