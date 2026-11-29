// The room's actor, driven through a fake Durable Object: who's in the room after any interleaving of connections,
// joins, renames, closes and hibernation

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { MOST_PEERS } from "../src/common/room.mts"
import { connect, drop, fakeContext, propose, wake } from "./fakes.mts"

type Step =
  | { kind: "connect"; andJoin?: string }
  | { kind: "join"; who: number; name: string }
  | { kind: "rename"; who: number; name: string }
  | { kind: "close"; who: number }
  | { kind: "hibernate" }
  /** A socket gone while the object was away, whose close it never heard */
  | { kind: "vanish"; who: number }
  | { kind: "junk"; who: number; text: string }

const name = fc
  .string({ minLength: 1, maxLength: 12 })
  .filter(name => name.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(name))
const who = fc.nat(12)

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ kind: "connect" as const }) },
  // Often enough to fill the room
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("connect" as const), andJoin: name }) },
  { weight: 6, arbitrary: fc.record({ kind: fc.constant("join" as const), who, name }) },
  {
    weight: 2,
    arbitrary: fc.record({ kind: fc.constant("rename" as const), who, name })
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("close" as const), who }) },
  { weight: 1, arbitrary: fc.constant({ kind: "hibernate" as const }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("vanish" as const), who }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("junk" as const),
      who,
      text: fc.oneof(fc.string(), fc.json())
    })
  }
)

test.prop([fc.array(step, { maxLength: 50, size: "max" })], { numRuns: 100 })(
  "the room's peers are exactly the connected peers whose join was accepted, after any interleaving of joins, renames, closes and hibernation; a full room refuses a join, a rename is only ever of one's own name, and every socket is told the room",
  async steps => {
    const context = fakeContext()
    let room = await wake(context)
    let now = 0
    room.now = () => now
    const sockets: (Awaited<ReturnType<typeof connect>> & { isOpen: boolean })[] = []
    /** What the room should hold: each joined peer's name */
    const expected = new Map<string, string>()
    const at = (i: number) => (sockets.length ? sockets[i % sockets.length] : undefined)

    for (const step of steps) {
      // Time passes between steps, so the join limit is never what decides
      now += 10_000
      const socket = "who" in step ? at(step.who) : undefined
      switch (step.kind) {
        case "connect": {
          const page = await connect(room)
          sockets.push({ ...page, isOpen: true })
          if (step.andJoin === undefined) break
          const receipt = await propose(room, sockets.at(-1)!, { kind: "join", name: step.andJoin })
          if (expected.size >= MOST_PEERS) expect(receipt).toBe("The room is full")
          else {
            expect(receipt).toBeUndefined()
            expected.set(page.peer, step.andJoin.trim())
          }
          break
        }
        case "join": {
          if (!socket?.isOpen) break
          const receipt = await propose(room, socket, { kind: "join", name: step.name })
          const isFull = !expected.has(socket.peer) && expected.size >= MOST_PEERS
          if (isFull) expect(receipt).toBe("The room is full")
          else {
            expect(receipt).toBeUndefined()
            expected.set(socket.peer, step.name.trim())
          }
          break
        }
        case "rename": {
          if (!socket?.isOpen) break
          const receipt = await propose(room, socket, { kind: "rename", name: step.name })
          if (!expected.has(socket.peer)) expect(receipt).toBe("Join first")
          else {
            expect(receipt).toBeUndefined()
            expected.set(socket.peer, step.name.trim())
          }
          break
        }
        case "close":
          if (!socket?.isOpen) break
          socket.isOpen = false
          expected.delete(socket.peer)
          await drop(room, context, socket.ws)
          break
        case "hibernate":
          room = await wake(context)
          room.now = () => now
          break
        case "vanish":
          if (!socket?.isOpen) break
          socket.isOpen = false
          socket.ws.readyState = 3
          context.sockets.delete(socket.ws)
          expected.delete(socket.peer)
          room = await wake(context)
          room.now = () => now
          break
        case "junk":
          if (socket?.isOpen)
            await room.webSocketMessage(socket.ws as unknown as WebSocket, step.text)
          break
      }

      const { state } = (await room.read()).decided
      expect(
        Object.fromEntries(Object.entries(state.peers).map(([peer, { name }]) => [peer, name]))
      ).toEqual(Object.fromEntries(expected))
      // And every connected socket was told the same
      for (const { ws, isOpen } of sockets)
        if (isOpen) expect(Object.keys(ws.state()!.peers).sort()).toEqual([...expected.keys()].sort())
    }
  }
)

test("a socket whose attachment has no minted identity is closed, by a message or on waking", async () => {
  const context = fakeContext()
  const room = await wake(context)
  const { FakeSocket } = await import("./fakes.mts")
  const stranger = new FakeSocket()
  context.acceptWebSocket(stranger)
  await room.webSocketMessage(stranger as unknown as WebSocket, JSON.stringify({ acked: 0, proposals: [] }))
  expect(stranger.readyState).toBe(3)
  expect(stranger.sent).toEqual([])

  const another = new FakeSocket()
  another.serializeAttachment({ __pk: { id: "from-partyserver" } })
  context.acceptWebSocket(another)
  await wake(context)
  expect(another.closed?.code).toBe(1008)
})

test("a peer is told its identity first, and its keepalive is answered without the object", async () => {
  const context = fakeContext()
  let pair: unknown
  context.setWebSocketAutoResponse = ((given: unknown) => void (pair = given)) as () => void
  const room = await wake(context)
  expect(pair).toMatchObject({ request: "ping", response: "pong" })
  const { ws, peer } = await connect(room)
  expect(JSON.parse(ws.sent[0])).toEqual({ kind: "hello", peer, secret: expect.any(String) })
  // A ping that reached the object anyway is no message, and nothing answers it
  const before = ws.sent.length
  await room.webSocketMessage(ws as unknown as WebSocket, "ping")
  expect(ws.sent.length).toBe(before)
})

test("tracks name only a session the proxy opened for the same peer", async () => {
  const context = fakeContext()
  const room = await wake(context)
  const a = await connect(room)
  const b = await connect(room)
  await propose(room, a, { kind: "join", name: "Ada" })
  await propose(room, b, { kind: "join", name: "Bo" })
  await room.opened(a.peer, "session-a")
  expect(
    (
      await propose(room, b, { kind: "tracks", session: "session-a",
        tracks: [{ name: "video-1", kind: "video" }]
      })
    )
  ).toBe("That session isn't yours")
  expect(
    (
      await propose(room, a, { kind: "tracks", session: "session-a",
        tracks: [{ name: "video-1", kind: "video" }]
      })
    )
  ).toBeUndefined()
  expect((await room.read()).decided.state.peers[a.peer]).toEqual({
    name: "Ada",
    session: "session-a",
    tracks: [{ name: "video-1", kind: "video" }]
  })
  // Gone, its sessions are no one's
  await drop(room, context, a.ws)
  expect((await room.read()).private.sessions).toEqual({})
})

test("a peer whose socket has gone quiet, its keepalive unanswered for a while, as when its network died, is dropped by the actor itself, so a page that comes back as a new peer isn't shown twice", async () => {
  const context = fakeContext()
  const room = await wake(context)
  let now = 1_000_000
  room.now = () => now
  const a = await connect(room)
  const b = await connect(room)
  await propose(room, a, { kind: "join", name: "Ada" })
  await propose(room, b, { kind: "join", name: "Bo" })
  const alarm = await context.storage.getAlarm()
  expect(alarm).not.toBeNull()
  // Ada's page keeps pinging; Bo's network has died, and the platform hasn't noticed
  now = alarm!
  a.ws.pinged = new Date(now - 1_000)
  await room.alarm()
  expect(Object.keys(room.read().decided.state.peers)).toEqual([a.peer])
  expect(b.ws.readyState).toBe(3)
  expect(a.ws.readyState).toBe(1)
  expect(await context.storage.getAlarm()).toBeGreaterThan(now)
})
