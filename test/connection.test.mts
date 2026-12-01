// The page's room connection (src/browser/connection.mts) against an actor played by hand: each proposal's promise
// settles with its own outcome, by its number, never with that of a newer proposal that replaced it under its key

import { afterEach, expect, vi } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { connectRoom } from "../src/browser/connection.mts"
import type { Command } from "../src/common/room.mts"
import { keyOf } from "../src/common/room.mts"

afterEach(() => void vi.unstubAllGlobals())

type Sent = { as?: string; proposals: { n: number; command: Command }[] }

const tick = () => new Promise(resolve => setTimeout(resolve))

/** The browser's WebSocket, opened at once and told who it is, with what the page sent and an actor's answers by hand */
const pageSockets = () => {
  const sockets: PageSocket[] = []
  class PageSocket extends EventTarget {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    readonly CONNECTING = 0
    readonly OPEN = 1
    readonly CLOSED = 3
    readyState = 0
    sent: Sent[] = []
    constructor() {
      super()
      sockets.push(this)
      setTimeout(() => {
        this.readyState = 1
        this.dispatchEvent(new Event("open"))
        // Each message is a task of its own, as a browser's are
        setTimeout(() => this.hear({ kind: "hello", peer: "ada", secret: "s" }))
      })
    }
    send(text: string) {
      if (text !== "ping") this.sent.push(JSON.parse(text) as Sent)
    }
    hear(message: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }))
    }
    close() {
      this.readyState = 3
      this.dispatchEvent(new Event("close"))
    }
  }
  return { PageSocket, sockets }
}

const command = fc.oneof(
  fc.constantFrom("A", "B", "C").map((name): Command => ({ kind: "rename", name })),
  fc.constantFrom("phone", "laptop").map((device): Command => ({ kind: "unsubscribe", device })),
  fc.constantFrom("phone", "laptop").map(
    (device): Command => ({
      kind: "subscribe",
      device,
      subscription: { endpoint: `https://push.test/${device}`, keys: { p256dh: "p", auth: "a" } }
    })
  )
)

const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("propose" as const), command }) },
  // The actor decides all that's been sent, refusing those chosen
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("answer" as const), refusing: fc.array(fc.boolean(), { maxLength: 8 }) }) }
)

type Outcome = { refusal: string | undefined } | "replaced"

const run = async (steps: ({ kind: "propose"; command: Command } | { kind: "answer"; refusing: boolean[] })[]) => {
  const { PageSocket, sockets } = pageSockets()
  vi.stubGlobal("WebSocket", PageSocket)
  vi.stubGlobal("location", { href: "https://ccall.test/c/room" })
  const room = connectRoom("room")
  room.identity.value
  for (let i = 0; i < 5 && !room.identity.peek(); i++) await tick()
  expect(room.identity.peek()?.peer).toBe("ada")

  const outcomes: Promise<Outcome>[] = []
  const expected: (Outcome | undefined)[] = []
  /** The calls pending under each key, by their places in the calls: more than one while each repeats the one before */
  const pending = new Map<string, { command: Command; calls: number[] }>()
  let v = 1
  let through = 0
  const answer = (refusing: boolean[]) => {
    const proposals = (sockets[0].sent.at(-1)?.proposals ?? []).filter(({ n }) => n > through)
    const refused: Record<number, string> = {}
    for (const [i, { n }] of proposals.entries()) if (refusing[i]) refused[n] = `No to ${n}`
    through = proposals.at(-1)?.n ?? through
    sockets[0].hear({ state: { peers: {} }, v: ++v, as: "ada", through, refused })
    for (const { n, command } of proposals) {
      for (const call of pending.get(keyOf(command))!.calls) expected[call] = { refusal: refused[n] }
      pending.delete(keyOf(command))
    }
  }

  for (const step of steps) {
    if (step.kind === "propose") {
      const key = keyOf(step.command)
      const before = pending.get(key)
      // The same command again is still the one pending, and hears its outcome; another replaces it
      const isSame = before && JSON.stringify(before.command) === JSON.stringify(step.command)
      if (before && !isSame) for (const call of before.calls) expected[call] = "replaced"
      pending.set(key, { command: step.command, calls: [...(isSame ? before.calls : []), outcomes.length] })
      expected.push(undefined)
      outcomes.push(
        room.propose(step.command).then(outcome =>
          outcome.kind === "replaced" ? "replaced" : { refusal: outcome.kind === "refused" ? outcome.reason : undefined }
        )
      )
    } else answer(step.refusing)
    await tick()
  }
  answer([])
  await tick()
  expect(await Promise.all(outcomes)).toEqual(expected)
  room.stop()
}

test("two renames before an answer, the second refused: the first was replaced, and only the second hears the refusal", () =>
  run([
    { kind: "propose", command: { kind: "rename", name: "A" } },
    { kind: "propose", command: { kind: "rename", name: "B" } },
    { kind: "answer", refusing: [true] }
  ]))

test.prop([fc.array(step, { maxLength: 16 })], { numRuns: 40 })(
  "each proposal settles with its own outcome: refused with the actor's reason, accepted, or replaced where a newer proposal under its key took its place before the actor answered",
  run
)

test("signals go out on the socket once it's said who this connection is, and those heard are told to each listener until it stops", async () => {
  const { PageSocket, sockets } = pageSockets()
  vi.stubGlobal("WebSocket", PageSocket)
  vi.stubGlobal("location", { href: "https://ccall.test/c/room" })
  const room = connectRoom("room")
  const heard: [string, unknown][] = []
  const stop = room.signals((from, data) => heard.push([from, data]))
  room.identity.value
  // Before the socket says who it is, nothing goes out, and nothing heard is taken
  room.signal("bo", "too soon")
  await tick()
  sockets[0].hear({ kind: "signal", from: "bo", data: "too soon" })
  for (let i = 0; i < 5 && !room.identity.peek(); i++) await tick()

  room.signal("bo", { sdp: "x" })
  sockets[0].hear({ kind: "signal", from: "bo", data: { candidate: "c" } })
  sockets[0].hear({ kind: "signal", data: "from no one" })
  stop()
  sockets[0].hear({ kind: "signal", from: "bo", data: "after" })

  expect(sockets[0].sent.filter(sent => Object(sent).kind === "signal")).toEqual([
    { kind: "signal", to: "bo", data: { sdp: "x" } }
  ])
  expect(heard).toEqual([["bo", { candidate: "c" }]])
  room.stop()
})
