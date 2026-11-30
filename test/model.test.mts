// The room's commands: parsing, which is all that stands between anything a socket sends and the actor's state, and
// the one transition the page shows what's pending with and the actor decides with

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { PUSH_SERVICES, commanded, parseCommand } from "../src/common/room.mts"

const anything = fc.oneof(fc.jsonValue(), fc.anything())

const KINDS = ["join", "rename", "tracks", "ring", "subscribe", "unsubscribe", "other"]

test.prop([fc.constantFrom(...KINDS), anything], { numRuns: 2_000 })(
  "every command's parse either refuses with a TypeError or gives a command of its own shape, whatever it's given",
  (kind, args) => {
    let parsed: unknown
    try {
      parsed = parseCommand({ ...Object(args), kind })
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError)
      return
    }
    // What's parsed survives the wire as it is
    expect(JSON.parse(JSON.stringify(parsed ?? null))).toEqual(parsed ?? null)
  }
)

test.prop([fc.string({ maxLength: 60, unit: "grapheme" })])(
  "a name is kept trimmed, 1 to 40 characters, with no control characters",
  given => {
    try {
      const { name } = parseCommand({ kind: "join", name: given }) as { name: string }
      expect(name.length).toBeGreaterThan(0)
      expect(name.length).toBeLessThanOrEqual(40)
      expect(name).toBe(name.trim())
      expect(name).not.toMatch(/[\u0000-\u001f\u007f]/)
    } catch (error) {
      expect(error).toBeInstanceOf(TypeError)
    }
  }
)

test.prop([fc.webUrl({ validSchemes: ["https", "http"] })])(
  "a subscription is kept only for https at a known push service",
  endpoint => {
    const host = new URL(endpoint).hostname
    const isKnown =
      new URL(endpoint).protocol === "https:" &&
      PUSH_SERVICES.some(service => host === service || host.endsWith(`.${service}`))
    const parse = () =>
      parseCommand({
        kind: "subscribe",
        device: "device-1",
        subscription: { endpoint, keys: { p256dh: "BKey", auth: "auth" } }
      })
    if (isKnown)
      expect((parse() as { subscription: { endpoint: string } }).subscription.endpoint).toBe(
        new URL(endpoint).href
      )
    else expect(parse).toThrow(TypeError)
  }
)

test("a rename is of the peer who proposes it, previewed with the same transition the actor decides with, and of a peer not in the room is refused", () => {
  const state = { peers: { p1: { name: "Ada", tracks: [] } } }
  expect(commanded(state, { kind: "rename", name: "Ada L." }, "p1")).toEqual({
    state: { peers: { p1: { name: "Ada L.", tracks: [] } } }
  })
  expect(commanded(state, { kind: "rename", name: "Bo" }, "p2")).toEqual({ refused: "Join first" })
  expect(commanded(state, { kind: "ring" }, "p1")).toEqual({ state })
})

test("a new room's id is 128 random bits, so a room can't be found by guessing, and is a room id", async () => {
  const { randomId } = await import("../src/common/utils/index.mts")
  const { ROOM } = await import("../src/common/room.mts")
  const ids = Array.from({ length: 100 }, randomId)
  expect(new Set(ids).size).toBe(100)
  for (const id of ids) {
    expect(id).toMatch(ROOM)
    expect(id).toMatch(/^[\w-]{22}$/)
  }
})
