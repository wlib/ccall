// Ringing: this device can ask to be rung when someone rings the room, by a push subscription the room's actor keeps
// privately under a device id from localStorage (never a peer, which lasts one connection). Ringing the room rings
// every other device subscribed in it

import { r, type Read } from "bruh/reactive"
import type { Subscription } from "send-push"
import { subscribe } from "send-push/client"
import type { Room } from "./connection.mts"
import { remembered } from "./inputs.mts"

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** This device's id, made once and kept */
const deviceId = () => {
  const kept = remembered("ccall-device")
  kept.value ??= crypto.randomUUID()
  return kept.peek()!
}

export const ringing = ({
  id,
  room,
  pushKey
}: {
  id: string
  room: Pick<Room, "propose">
  pushKey: () => Promise<string | null>
}) => {
  const device = deviceId()
  const subscribed = remembered(`ccall-rings:${id}`)
  const status = r("")
  const key = pushKey().catch(() => null)
  const isAvailable = r(false)
  void key.then(
    found =>
      (isAvailable.value = !!found && "PushManager" in globalThis && "serviceWorker" in navigator)
  )

  return {
    /** Whether rings can reach this device here: a key, push, and a service worker */
    isAvailable: isAvailable as Read<boolean>,
    isSubscribed: r(() => subscribed.value === "yes"),
    status: status as Read<string>,
    /** Asks to be rung here, from a tap, as iOS requires */
    subscribe: async () => {
      let subscription: PushSubscriptionJSON
      try {
        const publicKey = await key
        if (!publicKey) throw new Error("Ringing isn't set up here")
        subscription = await subscribe(await navigator.serviceWorker.ready, publicKey)
      } catch (error) {
        status.value = reasonOf(error)
        return
      }
      const outcome = await room.propose({ kind: "subscribe", device, subscription: subscription as Subscription })
      // One replaced, as by unsubscribing since, leaves the newer command to say what this device is
      if (outcome.kind === "accepted") {
        subscribed.value = "yes"
        status.value = ""
      } else if (outcome.kind === "refused") status.value = outcome.reason
    },
    unsubscribe: async () => {
      subscribed.value = undefined
      await room.propose({ kind: "unsubscribe", device })
    },
    /** Rings the room's other devices */
    ring: async () => {
      // Said anew each time, even when it's the same
      status.value = ""
      const outcome = await room.propose({ kind: "ring", device })
      status.value = outcome.kind === "refused" ? outcome.reason : outcome.kind === "accepted" ? "Rang" : ""
    }
  }
}
