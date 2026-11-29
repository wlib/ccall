// Reconnecting, through the page's real room connection and the room's real actor, over sockets bridged by hand: an
// identity is minted for each socket, so a command the actor decided just before its socket went, whose answer never
// arrived, is never sent again, nor decided as the next socket's peer, which joins as itself

import { afterEach, expect, test, vi } from "vitest"
import { watch } from "bruh/reactive"
import { connectRoom } from "../src/browser/connection.mts"
import type { Room } from "../src/worker/room.mts"
import { FakeSocket, drop, fakeContext, wake, type FakeContext } from "./fakes.mts"

afterEach(() => {
  vi.unstubAllGlobals()
})

type Sent = { as?: string; proposals: { n: number; command: { kind: string } }[] }

/** What a page sent, as who, with each command */
const sentOf = (text: string): Sent[] => (text === "ping" ? [] : [JSON.parse(text) as Sent])

/** The browser's WebSocket, each one accepted by the actor as a new server socket, and lost when a test says */
const bridge = (room: Room, context: FakeContext) => {
  const sockets: BrowserSocket[] = []
  /** Loses the socket that carries the next join, just after the actor has decided it, so no reply arrives */
  const losing = { join: false }

  class BrowserSocket extends EventTarget {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSED = 3
    readyState = 0
    sent: string[] = []
    server = new FakeSocket()
    #isLosing = false

    constructor(url: URL) {
      super()
      sockets.push(this)
      const send = this.server.send.bind(this.server)
      this.server.send = text => {
        send(text)
        if (this.#isLosing) return
        setTimeout(
          () =>
            this.readyState === 1 && this.dispatchEvent(new MessageEvent("message", { data: text }))
        )
      }
      setTimeout(async () => {
        this.readyState = 1
        this.dispatchEvent(new Event("open"))
        await room.accept(this.server as unknown as WebSocket, String(url).replace(/\/sync$/, ""))
      })
    }

    send(text: string) {
      if (this.readyState !== 1) throw new Error("Not open")
      this.sent.push(text)
      if (text === "ping") return
      const isJoin = sentOf(text).some(({ proposals }) => proposals.some(({ command }) => command.kind === "join"))
      if (isJoin && losing.join) {
        losing.join = false
        this.#isLosing = true
      }
      void room.webSocketMessage(this.server as unknown as WebSocket, text).then(() => {
        if (this.#isLosing) this.close()
      })
    }

    close() {
      if (this.readyState === 3) return
      this.readyState = 3
      this.dispatchEvent(new Event("close"))
      void drop(room, context, this.server)
    }
  }

  return { BrowserSocket, sockets, losing }
}

test("a join the actor decided just before its socket went, unanswered, is never sent again nor decided as the next socket's peer, which joins as itself", async () => {
  const context = fakeContext()
  const room = await wake(context)
  const { BrowserSocket, sockets, losing } = bridge(room, context)
  vi.stubGlobal("WebSocket", BrowserSocket)
  vi.stubGlobal("location", { href: "https://ccall.test/c/room" })

  const page = connectRoom("room")
  // As the call does: each identity joins as itself, once it's the connection's
  const joins: { peer: string; outcome: Promise<unknown> }[] = []
  losing.join = true
  const stop = watch([page.identity], () => {
    const me = page.identity.peek()
    if (me) joins.push({ peer: me.peer, outcome: page.propose({ kind: "join", name: "Ada" }) })
  })

  // The first socket's join is decided, and the socket is lost before its answer
  await vi.waitFor(() => expect(sockets[0]?.readyState).toBe(3))
  const [first] = joins
  // Taken as the first peer, in an answer that was never delivered
  expect(sockets[0].server.answers().at(-1)).toMatchObject({ as: first.peer, through: 1, refused: {} })

  // The next socket is a new peer, which joins anew
  await vi.waitFor(() => expect(joins).toHaveLength(2), { timeout: 3_000 })
  const [, second] = joins
  expect(second.peer).not.toBe(first.peer)
  // The first may or may not have taken effect as far as the page can tell, as its peer is gone
  expect(await first.outcome).toEqual({ kind: "unknown" })
  expect(await second.outcome).toEqual({ kind: "accepted" })

  // Nothing was sent again as the first peer, and only the second's own join as the second
  const sentLater = sockets.slice(1).flatMap(socket => socket.sent.flatMap(sentOf))
  expect(sentLater.every(({ as }) => as === second.peer)).toBe(true)
  expect(sentLater.flatMap(({ proposals }) => proposals.map(({ command }) => command.kind))).toContain("join")
  const { state } = (await room.read()).decided
  expect(Object.keys(state.peers)).toEqual([second.peer])
  expect(state.peers[second.peer].name).toBe("Ada")

  stop()
  page.stop()
})

test("a page whose socket stops answering, as a phone's across a change of network, gives it up within a keepalive and its deadline, and joins again as a new peer", async () => {
  vi.useFakeTimers()
  const context = fakeContext()
  const room = await wake(context)
  const { BrowserSocket, sockets } = bridge(room, context)
  vi.stubGlobal("WebSocket", BrowserSocket)
  vi.stubGlobal("location", { href: "https://ccall.test/c/room" })
  const page = connectRoom("room")
  const peers: string[] = []
  const stop = watch([page.identity], () => {
    const me = page.identity.peek()
    if (me) peers.push(me.peer)
  })
  await vi.advanceTimersByTimeAsync(10)
  expect(peers).toHaveLength(1)
  // The actor's auto-response never comes, as nothing reaches it any more
  sockets[0].dispatchEvent = () => true
  await vi.advanceTimersByTimeAsync(20_000 + 10_000)
  expect(sockets[0].readyState).toBe(3)
  expect(page.identity.peek()).toBeUndefined()
  await vi.advanceTimersByTimeAsync(600)
  expect(peers).toHaveLength(2)
  expect(page.identity.peek()?.peer).toBe(peers[1])
  stop()
  page.stop()
  vi.useRealTimers()
})
