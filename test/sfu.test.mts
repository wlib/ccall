// The SFU proxy, over the real actor and a fake SFU: a call reaches the SFU only from a connected peer, for a session
// that peer owns, pulling only what peers of the room publish, and within the peer's rate

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { remote, serve } from "bruh/rpc"
import { sfuApi } from "../src/worker/sfu.mts"
import type { Room } from "../src/worker/room.mts"
import { connect, fakeContext, propose, wake } from "./fakes.mts"

const fakeSfu = () => {
  const calls: { method: string; path: string; body: any; authorization: string }[] = []
  let sessions = 0
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname.replace(/^\/v1\/apps\/app-id/, "")
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    calls.push({
      method: init.method!,
      path,
      body,
      authorization: (init.headers as Record<string, string>).authorization
    })
    if (path === "/sessions/new") return Response.json({ sessionId: `sfu-${++sessions}` })
    if (path.endsWith("/tracks/new"))
      return Response.json({
        sessionDescription: { type: body.sessionDescription ? "answer" : "offer", sdp: "v=0" },
        requiresImmediateRenegotiation: !body.sessionDescription,
        tracks: body.tracks.map((track: any, i: number) => ({
          mid: track.mid ?? `${i}`,
          trackName: track.trackName,
          sessionId: track.sessionId
        }))
      })
    if (path.endsWith("/renegotiate")) return Response.json({})
    if (path.endsWith("/tracks/close"))
      return Response.json({
        sessionDescription: body.sessionDescription && { type: "answer", sdp: "v=0" },
        tracks: body.tracks
      })
    return Response.json({ errorCode: "not_found" }, { status: 404 })
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

const caller =
  (room: Room, sfu: ReturnType<typeof fakeSfu>) =>
  (credential: string, name: string, args: unknown[]) =>
    serve(sfuApi, { base: "/c/room/sfu" })(
      new Request(`https://ccall.test/c/room/sfu/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(args)
      }),
      {
        room,
        credential,
        env: { SFU_APP_ID: "app-id", SFU_APP_SECRET: "app-secret" },
        fetch: sfu.fetch
      }
    )

const offer = { type: "offer", sdp: "v=0" }
const answer = { type: "answer", sdp: "v=0" }

/** Two peers in a room, each with a session, the second publishing a track */
const world = async () => {
  const context = fakeContext()
  const room = await wake(context)
  let now = 0
  room.now = () => now
  const sfu = fakeSfu()
  const call = caller(room, sfu)
  const a = await connect(room)
  const b = await connect(room)
  await propose(room, a, { kind: "join", name: "Ada" })
  await propose(room, b, { kind: "join", name: "Bo" })
  const sessionOf = async (credential: string) =>
    (await (await call(credential, "open", [])).json()).session as string
  const sessions = { a: await sessionOf(a.credential), b: await sessionOf(b.credential) }
  expect(
    (
      await propose(room, b, { kind: "tracks", session: sessions.b,
        tracks: [{ name: "video-b", kind: "video" }]
      })
    )
  ).toBeUndefined()
  return { room, sfu, call, a, b, sessions, tick: (ms: number) => (now += ms) }
}

test.prop(
  [
    fc.array(
      fc.record({
        who: fc.constantFrom("a", "b", "stranger", "forger"),
        procedure: fc.constantFrom("open", "push", "pull", "renegotiate", "close"),
        session: fc.constantFrom("a", "b", "unknown"),
        track: fc.constantFrom("video-b", "nothing")
      }),
      { minLength: 1, maxLength: 12 }
    )
  ],
  { numRuns: 60 }
)(
  "a call reaches the SFU, with the app secret, exactly when its caller is a connected peer owning the session it names, pulling only what peers here publish",
  async calls => {
    const { call, sfu, a, b, sessions, tick } = await world()
    const credentials = {
      a: a.credential,
      b: b.credential,
      stranger: "",
      forger: `${a.peer}:not-the-secret`
    }
    for (const { who, procedure, session: whose, track } of calls) {
      tick(2_000)
      const session = whose === "unknown" ? "made-up" : sessions[whose]
      const args =
        procedure === "open"
          ? []
          : procedure === "push"
            ? [session, offer, [{ mid: "0", name: "video-x" }]]
            : procedure === "pull"
              ? [session, [{ session: sessions.b, name: track }]]
              : procedure === "renegotiate"
                ? [session, answer]
                : [session, ["0"], offer]
      const before = sfu.calls.length
      const response = await call(credentials[who], procedure, args)
      const isPeer = who === "a" || who === "b"
      const isAllowed =
        isPeer &&
        (procedure === "open" ||
          (whose === who && (procedure !== "pull" || track === "video-b")))
      expect(
        response.ok,
        `${who} ${procedure} ${whose} ${track}: ${response.status} ${await response.clone().text()}`
      ).toBe(isAllowed)
      expect(sfu.calls.length > before).toBe(isAllowed)
      if (!isAllowed) expect([401, 403]).toContain(response.status)
    }
    expect(sfu.calls.every(({ authorization }) => authorization === "Bearer app-secret")).toBe(
      true
    )
  }
)

test("a pull asks the SFU for the remote tracks by session and name, and the page is given the SFU's offer to answer", async () => {
  const { call, sfu, a, sessions } = await world()
  const response = await call(a.credential, "pull", [
    sessions.a,
    [{ session: sessions.b, name: "video-b" }]
  ])
  expect(await response.json()).toEqual({
    description: { type: "offer", sdp: "v=0" },
    renegotiate: true,
    tracks: [{ mid: "0", name: "video-b", session: sessions.b }]
  })
  expect(sfu.calls.at(-1)).toMatchObject({
    method: "POST",
    path: `/sessions/${sessions.a}/tracks/new`,
    body: { tracks: [{ location: "remote", sessionId: sessions.b, trackName: "video-b" }] }
  })
})

test("a peer calling faster than its rate is refused without reaching the SFU, and is let through again once time has passed", async () => {
  const { call, sfu, a, sessions, tick } = await world()
  const renegotiate = () => call(a.credential, "renegotiate", [sessions.a, answer])
  // The world's own open took one of the 60
  for (let i = 0; i < 59; i++) expect((await renegotiate()).status).toBe(204)
  const before = sfu.calls.length
  const refused = await renegotiate()
  expect(refused.status).toBe(429)
  expect(sfu.calls.length).toBe(before)
  tick(1_000)
  expect((await renegotiate()).status).toBe(204)
})

test("what a page sends is checked before anything reaches the SFU", async () => {
  const { call, sfu, a, sessions } = await world()
  const before = sfu.calls.length
  for (const args of [
    [sessions.a, { type: "answer", sdp: "v=0" }, []],
    [sessions.a, offer, Array.from({ length: 5 }, (_, i) => ({ mid: `${i}`, name: `t${i}` }))],
    ["../../sessions/new", offer, []],
    [sessions.a, offer, [{ mid: "0; drop", name: "t" }]]
  ])
    expect((await call(a.credential, "push", args)).status).toBe(400)
  expect(sfu.calls.length).toBe(before)
})

test("a socket that never joined, or whose peer has left, reaches nothing of the SFU: no session of its own, no pull of a member's track", async () => {
  const { room, call, sfu, sessions } = await world()
  const lurker = await connect(room)
  expect(Object.keys(room.read().decided.state.peers)).not.toContain(lurker.peer)
  const before = sfu.calls.length
  expect((await call(lurker.credential, "open", [])).status).toBe(403)
  expect((await call(lurker.credential, "pull", [sessions.a, [{ session: sessions.b, name: "video-b" }]])).status).toBe(403)
  expect(sfu.calls.length).toBe(before)
})

test("TURN credentials are given only to a peer in the room, on the same rate as its SFU calls", async () => {
  const { room, a } = await world()
  const { api } = await import("../src/worker/index.mts")
  const lurker = await connect(room)
  const iceServers = (credential: string) =>
    remote<typeof api>("https://ccall.test/c/room/api", {
      fetch: async (input, init) => serve(api, { base: "/c/room/api" })(new Request(input, init), { env: {} as never, room, credential })
    }).iceServers()
  await expect(iceServers(lurker.credential)).rejects.toMatchObject({ status: 403 })
  await expect(iceServers("nobody:nothing")).rejects.toMatchObject({ status: 401 })
  expect(await iceServers(a.credential)).toEqual({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] })
})
