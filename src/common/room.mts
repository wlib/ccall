// The room: who's in it, by the peer id the actor gave each connection, what a peer proposes of it, and the signals
// peers send each other through it. One transition for the page, which shows what's pending with it, and the actor,
// which decides with it after its rules. Media never passes through the room: each pair of peers connects directly

import type { Decision } from "bruh/propose"
import type { Subscription } from "send-push"

export type Kind = "audio" | "video"

export type Peer = { name: string }

export type RoomState = { peers: Record<string, Peer> }

/** What only the actor keeps, which never enters a frame */
export type RoomPrivate = {
  /** Each device's push subscription, by the device id it keeps in localStorage */
  subscriptions: Record<string, Subscription>
  /** The device each peer said it's on, for not ringing it */
  deviceOf: Record<string, string>
  /** Where the room is, for the link a ring carries */
  url?: string
}

export const MOST_PEERS = 8

//#region Parsing what anyone may send

const fail = (why: string): never => {
  throw new TypeError(why)
}

const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x)

/** A name to show: trimmed, without control characters, 1 to 40 characters */
export const parseName = (x: unknown) => {
  if (typeof x !== "string") return fail("A name is text")
  // eslint-disable-next-line no-control-regex
  const name = x.replace(/[\u0000-\u001f\u007f]/g, "").trim()
  if (!name || name.length > 40) return fail("A name is 1 to 40 characters")
  return name
}

const ID = /^[\w-]{1,128}$/

export const parseId = (x: unknown, what = "An id") =>
  typeof x === "string" && ID.test(x) ? x : fail(`${what} is letters, digits, _ and -`)

const BASE64URL = /^[\w-]+$/

/** The push services a subscription may point at, and their subdomains */
export const PUSH_SERVICES = [
  "push.apple.com",
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "notify.windows.com"
]

export const parseSubscription = (x: unknown): Subscription => {
  if (!isObject(x) || !isObject(x.keys)) return fail("A subscription is { endpoint, keys }")
  const {
    endpoint,
    keys: { p256dh, auth }
  } = x as { endpoint: unknown; keys: Record<string, unknown> }
  let url: URL
  try {
    url = new URL(String(endpoint))
  } catch {
    return fail("A subscription's endpoint is a URL")
  }
  if (
    url.protocol !== "https:" ||
    !PUSH_SERVICES.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
  )
    return fail("A subscription's endpoint is at a known push service")
  if (typeof p256dh !== "string" || !BASE64URL.test(p256dh) || p256dh.length > 100)
    return fail("A subscription's p256dh is base64url")
  if (typeof auth !== "string" || !BASE64URL.test(auth) || auth.length > 40)
    return fail("A subscription's auth is base64url")
  return { endpoint: url.href, keys: { p256dh, auth } }
}

//#endregion

/**
 * What a peer proposes of the room, which the actor decides (bruh/propose): taking a place under a name, renaming
 * itself, ringing the room's other devices, and keeping or dropping this device's push subscription for rings, which
 * the actor keeps privately
 */
export type Command =
  | { kind: "join"; name: string }
  | { kind: "rename"; name: string }
  | { kind: "ring"; device?: string }
  | { kind: "subscribe"; device: string; subscription: Subscription }
  | { kind: "unsubscribe"; device: string }

/** A command as anyone may send it, made one, or a TypeError saying why it isn't */
export const parseCommand = (x: unknown): Command => {
  if (!isObject(x)) return fail("A command is { kind, … }")
  switch (x.kind) {
    case "join":
    case "rename":
      return { kind: x.kind, name: parseName(x.name) }
    case "ring":
      return { kind: "ring", ...(x.device !== undefined && { device: parseId(x.device, "A device") }) }
    case "subscribe":
      return { kind: "subscribe", device: parseId(x.device, "A device"), subscription: parseSubscription(x.subscription) }
    case "unsubscribe":
      return { kind: "unsubscribe", device: parseId(x.device, "A device") }
    default:
      return fail("No such command")
  }
}

/**
 * The room once a command has taken effect, as the peer `by`, or why it can't: the one transition, which the page
 * shows what it has pending with and the actor decides with, after its rules. Ringing and subscriptions change
 * nothing anyone sees
 */
export const commanded = (state: RoomState, command: Command, by: string): Decision<RoomState> => {
  const peer = Object.hasOwn(state.peers, by) ? state.peers[by] : undefined
  const changed = (made: Peer) => ({ state: { peers: { ...state.peers, [by]: made } } })
  switch (command.kind) {
    case "join":
      return changed({ ...peer, name: command.name })
    case "rename":
      return peer ? changed({ ...peer, name: command.name }) : { refused: "Join first" }
    default:
      return { state }
  }
}

/** Where a command waits while it's unanswered, one a key, a newer one in place of an older */
export const keyOf = (command: Command) =>
  command.kind === "subscribe" || command.kind === "unsubscribe" ? `device:${command.device}` : command.kind

/** A room's id, as it appears in its path */
export const ROOM = /^[\w-]{1,64}$/

/**
 * A signal for another peer, as a page sends it to the room, which passes `data` on without reading it: what the
 * peers negotiate their connection with
 */
export type SignalTo = { kind: "signal"; to: string; data: unknown }

/** A signal as the room passes it on, from the peer it came from */
export type SignalFrom = { kind: "signal"; from: string; data: unknown }
