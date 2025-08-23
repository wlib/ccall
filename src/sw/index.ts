// import type { NotificationData } from "../common/notifications"

const sw = self as any as ServiceWorkerGlobalScope

const install = async () => {
  console.log("Installing service worker")
}

sw.addEventListener("install", event => {
  event.waitUntil(install())
})

// sw.addEventListener("fetch", event => {
//   event.respondWith(caches.match(event.request).then(resp => resp ?? fetch(event.request)))
// })

// sw.addEventListener("push", event => {
//   if (Notification.permission !== "granted") return

//   const data: NotificationData = event.data?.json() || {}
//   const title = data.title || "ccall"
//   const options: NotificationOptions = {
//     body: data.body,
//     icon: "/icon-192.png",
//     silent: data.silent ?? false,
//     requireInteraction: data.requireInteraction ?? true,
//     data
//   }
//   ;(options as any).vibrate = data.vibrate ? [200, 100, 200] : undefined
//   event.waitUntil(sw.registration.showNotification(title, options))
// })

// sw.addEventListener("notificationclick", event => {
//   event.notification.close()
//   const data: NotificationData = event.notification.data || {}
//   event.waitUntil(sw.clients.openWindow(data.url || "/"))
// })
