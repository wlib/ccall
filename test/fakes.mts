// A Durable Object's state as far as the room's actor uses it: its synchronous key-value storage, hibernatable
// sockets with attachments and tags, and the platform's callbacks driven by hand. A page's end speaks the protocol
// with bruh/propose's own functions

import { type Answer, type Queue, propose as proposed, taken, toSend } from "bruh/propose"
import { Room } from "../src/worker/room.mts"
import type { Env } from "../src/worker/env.mts"
import { type Command, type RoomState, type SignalFrom, keyOf } from "../src/common/room.mts"

/** Kept as a copy, as the platform keeps a value serialized, and kept across wakes */
export const fakeDurableStorage = () => {
  const values = new Map<string, unknown>()
  let alarm: number | null = null
  return {
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => void (alarm = at),
    deleteAlarm: async () => void (alarm = null),
    kv: {
      get: (key: string) => structuredClone(values.get(key)),
      put: (key: string, value: unknown) => void values.set(key, structuredClone(value)),
      delete: (key: string) => values.delete(key)
    }
  }
}

/** The server end of a hibernatable socket */
export class FakeSocket {
  readyState = 1
  sent: string[] = []
  tags: string[] = []
  closed?: { code?: number; reason?: string }
  /** When the platform last answered its keepalive without waking the object, if ever */
  pinged?: Date
  #attachment: unknown = null
  send(text: string) {
    if (this.readyState !== 1) throw new Error("Not open")
    this.sent.push(text)
  }
  close(code?: number, reason?: string) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closed = { code, reason }
  }
  serializeAttachment(attachment: unknown) {
    this.#attachment = structuredClone(attachment)
  }
  deserializeAttachment() {
    return structuredClone(this.#attachment)
  }
  /** What the actor said to it of the room: neither its identity nor signals */
  answers() {
    return this.sent.flatMap(text => {
      const message = JSON.parse(text)
      return message.kind === "hello" || message.kind === "signal" ? [] : [message as Answer<RoomState>]
    })
  }
  /** The signals other peers sent it */
  signals() {
    return this.sent.flatMap(text => {
      const message = JSON.parse(text)
      return message.kind === "signal" ? [message as SignalFrom] : []
    })
  }
  /** The room as it was last told it */
  state() {
    return this.answers().at(-1)?.state
  }
}

export const fakeContext = () => {
  const sockets = new Set<FakeSocket>()
  const context = {
    storage: fakeDurableStorage(),
    sockets,
    /** What the last blockConcurrencyWhile waits for */
    ready: Promise.resolve() as Promise<unknown>,
    acceptWebSocket: (ws: FakeSocket, tags: string[] = []) => {
      ws.tags = tags
      sockets.add(ws)
    },
    getWebSockets: (tag?: string) =>
      [...sockets].filter(ws => tag === undefined || ws.tags.includes(tag)),
    setWebSocketAutoResponse: () => {},
    getWebSocketAutoResponseTimestamp: (ws: FakeSocket) => ws.pinged ?? null,
    blockConcurrencyWhile: <T,>(f: () => Promise<T>) => (context.ready = f())
  }
  return context
}

export type FakeContext = ReturnType<typeof fakeContext>

/** An actor over a fake context, as the platform makes one on each wake */
export const wake = async (context: FakeContext, env: Partial<Env> = {}) => {
  const room = new Room(context as unknown as DurableObjectState, env as Env)
  await context.ready
  return room
}

/** A page's end of things, accepted, with a queue of its own that proposes as its peer */
export const connect = async (room: Room, url = "https://ccall.test/c/room") => {
  const ws = new FakeSocket()
  const { peer, secret } = await room.accept(ws as unknown as WebSocket, url)
  const queue: Queue<RoomState, Command> = { state: { peers: {} }, v: 0, as: peer, n: 0, pending: {}, refused: {} }
  return { ws, peer, secret, credential: `${peer}:${secret}`, queue }
}

/**
 * Proposes a command on a socket, as a page does, and takes in the answer
 * @returns why it was refused, or nothing where it was taken
 */
export const propose = async (room: Room, page: { ws: FakeSocket; queue: Queue<RoomState, Command> }, command: Command) => {
  const key = keyOf(command)
  page.queue = proposed(page.queue, key, command)
  await room.webSocketMessage(page.ws as unknown as WebSocket, JSON.stringify(toSend(page.queue)))
  const answer = page.ws.answers().at(-1)
  if (answer) page.queue = taken(page.queue, answer)
  return Object.hasOwn(page.queue.pending, key) ? "unanswered" : page.queue.refused[key]?.reason
}

/** The platform delivering a close */
export const drop = async (room: Room, context: FakeContext, ws: FakeSocket) => {
  ws.readyState = 3
  context.sockets.delete(ws)
  await room.webSocketClose(ws as unknown as WebSocket, 1006)
}
