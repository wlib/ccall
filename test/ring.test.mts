// Ringing: a ring pushes to the room's other subscribed devices only, and no subscription ever reaches a frame

import { afterEach, expect, vi } from "vitest"
import { fc, test } from "@fast-check/vitest"
import type { Subscription } from "send-push"
import { connect, drop, fakeContext, propose, wake } from "./fakes.mts"

afterEach(() => void vi.unstubAllGlobals())

const VAPID = {
  VAPID_PUBLIC_KEY: "BPublic",
  VAPID_PRIVATE_KEY: "private",
  VAPID_SUBJECT: "mailto:test@ccall.test"
}

const subscriptionOf = (device: string): Subscription => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${device}-endpoint`,
  keys: { p256dh: `${device}P256dh`, auth: `${device}Auth` }
})

test.prop(
  [fc.array(fc.record({ stays: fc.boolean() }), { maxLength: 6 }), fc.boolean()],
  { numRuns: 40 }
)(
  "a ring is pushed to every device subscribed in the room but the ringer's and those of peers in the room, and no frame carries a subscription",
  async (subscribers, isRingerSubscribed) => {
    const context = fakeContext()
    const room = await wake(context, VAPID)
    let now = 0
    room.now = () => (now += 1_000)
    const pushed: { endpoint: string; message: unknown }[] = []
    room.push = async (subscription, message) => {
      pushed.push({ endpoint: subscription.endpoint, message: JSON.parse(String(message)) })
      return { kind: "sent" }
    }
    const sockets = []
    const expected: string[] = []
    for (const [i, { stays }] of subscribers.entries()) {
      const peer = await connect(room)
      sockets.push(peer.ws)
      const device = `device${i}`
      expect(await propose(room, peer, { kind: "join", name: `P${i}` })).toBeUndefined()
      expect(
        (
          await propose(room, peer, { kind: "subscribe", device,
            subscription: subscriptionOf(device)
          })
        )
      ).toBeUndefined()
      if (stays) continue
      await drop(room, context, peer.ws)
      expected.push(subscriptionOf(device).endpoint)
    }
    const ringer = await connect(room)
    sockets.push(ringer.ws)
    await propose(room, ringer, { kind: "join", name: "Ringer" })
    if (isRingerSubscribed)
      await propose(room, ringer, { kind: "subscribe", device: "ringer",
        subscription: subscriptionOf("ringer")
      })
    expect(
      (await propose(room, ringer, { kind: "ring", device: "ringer" }))
    ).toBeUndefined()

    expect(pushed.map(({ endpoint }) => endpoint).sort()).toEqual(expected.sort())
    for (const { message } of pushed)
      expect(message).toEqual({
        title: "ccall",
        body: "Ringer is calling",
        url: "https://ccall.test/c/room",
        tag: "ring:https://ccall.test/c/room"
      })
    const everything = sockets.flatMap(ws => ws.sent).join("\n")
    for (const device of [...subscribers.keys()].map(i => `device${i}`).concat("ringer")) {
      expect(everything).not.toContain(subscriptionOf(device).endpoint)
      expect(everything).not.toContain(subscriptionOf(device).keys.p256dh)
    }
  }
)

test("a room is rung at most twice in thirty seconds, only by someone in it, and a subscription its push service says is gone is forgotten", async () => {
  const context = fakeContext()
  const room = await wake(context, VAPID)
  let now = 0
  room.now = () => now
  let answer: "sent" | "gone" = "gone"
  const pushed: string[] = []
  room.push = async subscription => {
    pushed.push(subscription.endpoint)
    return { kind: answer }
  }
  const away = await connect(room)
  await propose(room, away, { kind: "join", name: "Away" })
  await propose(room, away, { kind: "subscribe", device: "away",
    subscription: subscriptionOf("away")
  })
  await drop(room, context, away.ws)
  const ringer = await connect(room)
  expect(await propose(room, ringer, { kind: "ring" })).toBe("Join first")
  await propose(room, ringer, { kind: "join", name: "Ringer" })
  expect(await propose(room, ringer, { kind: "ring" })).toBeUndefined()
  expect(pushed).toEqual([subscriptionOf("away").endpoint])
  expect((await room.read()).private.subscriptions).toEqual({})

  answer = "sent"
  const other = await connect(room)
  await propose(room, other, { kind: "join", name: "Other" })
  await propose(room, other, { kind: "subscribe", device: "other",
    subscription: subscriptionOf("other")
  })
  await drop(room, context, other.ws)
  expect(await propose(room, ringer, { kind: "ring" })).toBeUndefined()
  expect(await propose(room, ringer, { kind: "ring" })).toBe("The room was rung just now")
  now += 30_000
  expect(await propose(room, ringer, { kind: "ring" })).toBeUndefined()
  expect(pushed).toHaveLength(3)
})

test("a subscription at a push service that isn't one is refused, and kept nowhere", async () => {
  const context = fakeContext()
  const room = await wake(context, VAPID)
  const peer = await connect(room)
  await propose(room, peer, { kind: "join", name: "Ada" })
  const receipt = await propose(room, peer, { kind: "subscribe", device: "device1",
    subscription: { endpoint: "https://evil.example/push", keys: { p256dh: "a", auth: "b" } }
  })
  expect(receipt).toBe("A subscription's endpoint is at a known push service")
  expect((await room.read()).private.subscriptions).toEqual({})
})

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url")

test("with send-push itself, a ring is one encrypted POST to the subscription's endpoint, signed with the room's VAPID key", async () => {
  const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign"
  ])
  const browser = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits"
  ])
  const env = {
    VAPID_PUBLIC_KEY: base64url(await crypto.subtle.exportKey("raw", vapid.publicKey)),
    VAPID_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", vapid.privateKey)).d!,
    VAPID_SUBJECT: "mailto:test@ccall.test"
  }
  const subscription: Subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/real",
    keys: {
      p256dh: base64url(await crypto.subtle.exportKey("raw", browser.publicKey)),
      auth: base64url(crypto.getRandomValues(new Uint8Array(16)))
    }
  }
  const posted: Request[] = []
  vi.stubGlobal("fetch", async (request: Request) => {
    posted.push(request)
    return new Response(null, { status: 201 })
  })
  const context = fakeContext()
  const room = await wake(context, env)
  const away = await connect(room)
  await propose(room, away, { kind: "join", name: "Away" })
  await propose(room, away, { kind: "subscribe", device: "away", subscription })
  await drop(room, context, away.ws)
  const ringer = await connect(room)
  await propose(room, ringer, { kind: "join", name: "Ringer" })
  await propose(room, ringer, { kind: "ring" })
  expect(posted).toHaveLength(1)
  const [request] = posted
  expect(request.url).toBe(subscription.endpoint)
  expect(request.headers.get("content-encoding")).toBe("aes128gcm")
  expect(request.headers.get("authorization")).toMatch(
    new RegExp(`^vapid t=.+, k=${env.VAPID_PUBLIC_KEY}$`)
  )
  expect(request.headers.get("urgency")).toBe("high")
})

test("only a peer in the room keeps a subscription for its rings, so sockets that never join can't fill its devices", async () => {
  const context = fakeContext()
  const room = await wake(context, VAPID)
  const lurker = await connect(room)
  expect(
    await propose(room, lurker, { kind: "subscribe", device: "lurker", subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "BKey", auth: "auth" } } })
  ).toBe("Join first")
  expect(room.read().private.subscriptions).toEqual({})
})
