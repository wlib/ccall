// The room relaying signals, driven through a fake Durable Object: a signal reaches exactly the peer it's for, from
// the peer that sent it, as it was sent, and only between peers in the room; none is decided, kept, or told anyone
// else, and a peer sending too many or too much is dropped

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { connect, drop, fakeContext, propose, wake } from "./fakes.mts"

type Step =
  | { kind: "connect"; andJoin: boolean }
  | { kind: "join"; who: number }
  | { kind: "close"; who: number }
  | { kind: "signal"; who: number; to: number; data: unknown }
  /** To someone who isn't a peer here at all, or to itself */
  | { kind: "astray"; who: number; to: "stranger" | "self"; data: unknown }

const who = fc.nat(8)
const data = fc.jsonValue({ maxDepth: 3 })

const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("connect" as const), andJoin: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("join" as const), who }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("close" as const), who }) },
  { weight: 5, arbitrary: fc.record({ kind: fc.constant("signal" as const), who, to: who, data }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("astray" as const),
      who,
      to: fc.constantFrom("stranger" as const, "self" as const),
      data
    })
  }
)

const send = (to: string, data: unknown) => JSON.stringify({ kind: "signal", to, data })

test.prop([fc.array(step, { maxLength: 40 })], { numRuns: 100 })(
  "a signal reaches exactly the peer it's for, from its sender, as it was sent, and only from a peer in the room to another; the room as decided never changes for one",
  async steps => {
    const context = fakeContext()
    const room = await wake(context)
    let now = 0
    room.now = () => now
    const pages: (Awaited<ReturnType<typeof connect>> & { isOpen: boolean; isIn: boolean })[] = []
    /** What each peer should have heard, in order */
    const expected = new Map<string, { kind: "signal"; from: string; data: unknown }[]>()
    const at = (i: number) => (pages.length ? pages[i % pages.length] : undefined)

    for (const step of steps) {
      // Time passes between steps, so no limit is what decides
      now += 10_000
      switch (step.kind) {
        case "connect": {
          const page = { ...(await connect(room)), isOpen: true, isIn: false }
          pages.push(page)
          expected.set(page.peer, [])
          if (step.andJoin) page.isIn = (await propose(room, page, { kind: "join", name: "P" })) === undefined
          break
        }
        case "join": {
          const page = at(step.who)
          if (page?.isOpen) page.isIn = (await propose(room, page, { kind: "join", name: "P" })) === undefined
          break
        }
        case "close": {
          const page = at(step.who)
          if (!page?.isOpen) break
          page.isOpen = page.isIn = false
          await drop(room, context, page.ws)
          break
        }
        case "signal": {
          const [page, to] = [at(step.who), at(step.to)]
          if (!page?.isOpen || !to) break
          const before = room.read()
          await room.webSocketMessage(page.ws as unknown as WebSocket, send(to.peer, step.data))
          if (page.isIn && to.isIn && page !== to)
            // As JSON carries it, which has no -0
            expected.get(to.peer)!.push({ kind: "signal", from: page.peer, data: JSON.parse(JSON.stringify(step.data)) })
          expect(room.read()).toEqual(before)
          break
        }
        case "astray": {
          const page = at(step.who)
          if (!page?.isOpen) break
          const before = room.read()
          await room.webSocketMessage(
            page.ws as unknown as WebSocket,
            send(step.to === "self" ? page.peer : "stranger", step.data)
          )
          expect(room.read()).toEqual(before)
          break
        }
      }
      for (const page of pages) expect(page.ws.signals()).toEqual(expected.get(page.peer))
    }
  }
)

/** Two peers in a room, and a third connected but not in it */
const world = async () => {
  const context = fakeContext()
  const room = await wake(context)
  let now = 0
  room.now = () => now
  const [a, b, lurker] = [await connect(room), await connect(room), await connect(room)]
  await propose(room, a, { kind: "join", name: "Ada" })
  await propose(room, b, { kind: "join", name: "Bo" })
  return { room, a, b, lurker, tick: (ms: number) => (now += ms) }
}

test("the room stamps who a signal is from, whatever the sender says, and passes nothing to a peer not in the room", async () => {
  const { room, a, b, lurker } = await world()
  await room.webSocketMessage(
    a.ws as unknown as WebSocket,
    JSON.stringify({ kind: "signal", to: b.peer, from: lurker.peer, data: { sdp: "x" } })
  )
  expect(b.ws.signals()).toEqual([{ kind: "signal", from: a.peer, data: { sdp: "x" } }])
  await room.webSocketMessage(a.ws as unknown as WebSocket, send(lurker.peer, "hi"))
  await room.webSocketMessage(lurker.ws as unknown as WebSocket, send(a.peer, "hi"))
  expect(lurker.ws.signals()).toEqual([])
  expect(a.ws.signals()).toEqual([])
})

test("a peer signalling faster than its rate is dropped, and heard again once time has passed", async () => {
  const { room, a, b, tick } = await world()
  for (let i = 0; i < 610; i++) await room.webSocketMessage(a.ws as unknown as WebSocket, send(b.peer, i))
  expect(b.ws.signals()).toHaveLength(600)
  tick(1_000)
  await room.webSocketMessage(a.ws as unknown as WebSocket, send(b.peer, "later"))
  expect(b.ws.signals().at(-1)?.data).toBe("later")
})

test("a signal larger than an offer could be is dropped", async () => {
  const { room, a, b } = await world()
  await room.webSocketMessage(a.ws as unknown as WebSocket, send(b.peer, "x".repeat(70_000)))
  await room.webSocketMessage(a.ws as unknown as WebSocket, send(b.peer, "x".repeat(60_000)))
  expect(b.ws.signals().map(({ data }) => (data as string).length)).toEqual([60_000])
})
