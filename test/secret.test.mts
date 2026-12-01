// The room's secret and the MACs made with it: a description's fingerprints are found wherever they're written, a
// MAC holds only for the same fingerprints, peers, room, and secret, and a link without its secret has no key at all

import { afterEach, expect, vi } from "vitest"
import { fc, test } from "@fast-check/vitest"
import {
  fingerprintsOf,
  isSigned,
  keepSecret,
  keptSecret,
  keyOf,
  lastRoom,
  newSecret,
  secretOf,
  sign,
  type Described
} from "../src/browser/secret.mts"
import { bytesOf } from "../src/common/utils/index.mts"

afterEach(() => void vi.unstubAllGlobals())

const hex = fc
  .uint8Array({ minLength: 32, maxLength: 32 })
  .map(bytes => [...bytes].map(byte => byte.toString(16).toUpperCase().padStart(2, "0")).join(":"))

const fingerprint = fc
  .tuple(fc.constantFrom("sha-256", "sha-384", "sha-512"), hex)
  .map(([algorithm, hash]) => `a=fingerprint:${algorithm} ${hash}`)

/** Any other line a description has, none of them about a fingerprint */
const other = fc.oneof(
  fc.constantFrom("v=0", "s=-", "t=0 0", "a=group:BUNDLE 0 1", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=setup:actpass"),
  fc.string({ unit: "grapheme-ascii" }).filter(line => !/fingerprint|[\r\n]/i.test(line))
)

/** A description's lines, some of them fingerprints, and the fingerprints among them */
const lines = fc.array(fc.oneof(other, fingerprint), { maxLength: 30 })
const withFingerprint = fc
  .tuple(lines, fingerprint, lines)
  .map(([before, one, after]) => [...before, one, ...after])

const sdpOf = (lines: string[], newline = "\r\n") => lines.join(newline)

const id = fc.stringMatching(/^[\w-]{1,36}$/)
const secret = fc.uint8Array({ minLength: 32, maxLength: 32 }).map(bytes =>
  btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")
)

test.prop([lines, fc.constantFrom("\r\n", "\n")])(
  "a description's fingerprints are every line that names one, as written and in order",
  (lines, newline) => {
    expect(fingerprintsOf(sdpOf(lines, newline))).toEqual(lines.filter(line => line.startsWith("a=fingerprint:")))
  }
)

test("anything that could pass for a fingerprint counts as one, so none is left out of the MAC", () => {
  expect(fingerprintsOf("v=0\r\nA=FINGERPRINT:sha-256 AB\r\n a=fingerprint:sha-1 CD\r\nx-fingerprint")).toEqual([
    "A=FINGERPRINT:sha-256 AB",
    " a=fingerprint:sha-1 CD",
    "x-fingerprint"
  ])
})

test("a new room's secret is 256 random bits, and is what a link's fragment is read as, with or without its #", () => {
  const secrets = Array.from({ length: 100 }, newSecret)
  expect(new Set(secrets).size).toBe(100)
  for (const made of secrets) {
    expect(bytesOf(made)).toHaveLength(32)
    expect(secretOf(made)).toBe(made)
    expect(secretOf(`#${made}`)).toBe(made)
  }
})

test.prop([fc.string({ maxLength: 60 })])(
  "a fragment that isn't a secret, as one missing or cut short, gives none",
  fragment => {
    fc.pre(!/^#?[\w-]{43}$/.test(fragment))
    expect(secretOf(fragment)).toBeUndefined()
  }
)

test.prop([secret, id, id, id, withFingerprint])(
  "a description's MAC holds for its own fingerprints, peers, and room under the same secret",
  async (secret, room, from, to, lines) => {
    const described = { room, from, to, sdp: sdpOf(lines) }
    const key = await keyOf(secret)
    expect(await isSigned(key, described, await sign(key, described))).toBe(true)
    // Made anew from the same secret, as the other peer makes it
    expect(await isSigned(await keyOf(secret), described, await sign(key, described))).toBe(true)
  }
)

/** One thing about a description changed, as a server in the middle would, or a key from another secret */
const changes = fc.oneof(
  fc.record({ kind: fc.constant("fingerprint" as const), to: fingerprint }),
  fc.record({ kind: fc.constant("added" as const), line: fingerprint }),
  fc.constant({ kind: "removed" as const }),
  fc.record({ kind: fc.constantFrom("room" as const, "from" as const, "to" as const), to: id }),
  fc.constant({ kind: "swapped" as const }),
  fc.record({ kind: fc.constant("secret" as const), to: secret })
)

test.prop([secret, id, id, id, withFingerprint, changes])(
  "a MAC doesn't hold once a fingerprint is swapped, added, or removed, the peers or room differ, or the key is another secret's",
  async (secret, room, from, to, lines, change) => {
    const described: Described = { room, from, to, sdp: sdpOf(lines) }
    const key = await keyOf(secret)
    const mac = await sign(key, described)
    const at = lines.findIndex(line => line.startsWith("a=fingerprint:"))
    const changed: Described =
      change.kind === "fingerprint"
        ? { ...described, sdp: sdpOf(lines.with(at, change.to)) }
        : change.kind === "added"
          ? { ...described, sdp: sdpOf([...lines, change.line]) }
          : change.kind === "removed"
            ? { ...described, sdp: sdpOf(lines.toSpliced(at, 1)) }
            : change.kind === "swapped"
              ? { ...described, from: to, to: from }
              : change.kind === "secret"
                ? described
                : { ...described, [change.kind]: change.to }
    const verifying = change.kind === "secret" ? await keyOf(change.to) : key
    const isSame =
      JSON.stringify([changed.room, changed.from, changed.to, fingerprintsOf(changed.sdp)]) ===
        JSON.stringify([room, from, to, fingerprintsOf(described.sdp)]) &&
      (change.kind !== "secret" || change.to === secret)
    expect(await isSigned(verifying, changed, mac)).toBe(isSame)
  }
)

test.prop([secret, id, id, id, lines, withFingerprint])(
  "what a MAC is over is the fingerprints alone of a description: the rest may change, as candidates and codecs do",
  async (secret, room, from, to, extra, lines) => {
    const key = await keyOf(secret)
    const mac = await sign(key, { room, from, to, sdp: sdpOf(lines) })
    const others = extra.filter(line => !/fingerprint/i.test(line))
    expect(await isSigned(key, { room, from, to, sdp: sdpOf([...others, ...lines, ...others]) }, mac)).toBe(true)
  }
)

test.prop([secret, fc.array(other, { maxLength: 10 }), fc.string()])(
  "a description with no fingerprint, or a MAC that isn't base64url, is refused as a value, never thrown",
  async (secret, lines, mac) => {
    const key = await keyOf(secret)
    const bare = { room: "room", from: "a", to: "b", sdp: sdpOf(lines) }
    expect(await isSigned(key, bare, await sign(key, bare))).toBe(false)
    const described = { ...bare, sdp: sdpOf([...lines, "a=fingerprint:sha-256 AB:CD"]) }
    expect(await isSigned(key, described, `${mac}!`)).toBe(false)
  }
)

/** localStorage, or one that throws as when storage is blocked */
const storage = (isBlocked = false) => {
  const items = new Map<string, string>()
  const blocked = () => {
    throw new DOMException("Blocked", "SecurityError")
  }
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (isBlocked ? blocked() : (items.get(key) ?? null)),
    setItem: (key: string, value: string) => (isBlocked ? blocked() : void items.set(key, value))
  })
  return items
}

test("a room's secret is kept by the room's id, and read back only as a secret, nothing where storage is blocked", () => {
  const items = storage()
  const [first, second] = [newSecret(), newSecret()]
  expect(keptSecret("room-a")).toBeUndefined()
  keepSecret("room-a", first)
  keepSecret("room-b", second)
  expect(keptSecret("room-a")).toBe(first)
  expect(keptSecret("room-b")).toBe(second)
  items.set("ccall-secret:room-c", "not a secret")
  expect(keptSecret("room-c")).toBeUndefined()

  storage(true)
  expect(() => keepSecret("room-a", first)).not.toThrow()
  expect(keptSecret("room-a")).toBeUndefined()
})

test("the room last kept is the one the app opens again, while its secret is kept, and none where storage is blocked", () => {
  const items = storage()
  expect(lastRoom()).toBeUndefined()
  keepSecret("room-a", newSecret())
  keepSecret("room-b", newSecret())
  expect(lastRoom()).toBe("room-b")
  keepSecret("room-a", newSecret())
  expect(lastRoom()).toBe("room-a")
  items.delete("ccall-secret:room-a")
  expect(lastRoom()).toBeUndefined()

  storage(true)
  expect(lastRoom()).toBeUndefined()
})
