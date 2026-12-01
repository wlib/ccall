// The calls the page makes, over the real actor: TURN credentials are relayed bandwidth, so they're given only to a
// peer in the room, within its rate

import { expect } from "vitest"
import { test } from "@fast-check/vitest"
import { remote, serve } from "bruh/rpc"
import { api } from "../src/worker/index.mts"
import { connect, fakeContext, propose, wake } from "./fakes.mts"

test("TURN credentials are given only to a peer in the room, and within its rate", async () => {
  const room = await wake(fakeContext())
  let now = 0
  room.now = () => now
  const a = await connect(room)
  const lurker = await connect(room)
  await propose(room, a, { kind: "join", name: "Ada" })
  const iceServers = (credential: string) =>
    remote<typeof api>("https://ccall.test/c/room/api", {
      fetch: async (input, init) =>
        serve(api, { base: "/c/room/api" })(new Request(input, init), { env: {} as never, room, credential })
    }).iceServers()

  await expect(iceServers(lurker.credential)).rejects.toMatchObject({ status: 403 })
  await expect(iceServers("nobody:nothing")).rejects.toMatchObject({ status: 401 })
  await expect(iceServers(`${a.peer}:not-the-secret`)).rejects.toMatchObject({ status: 401 })
  for (let i = 0; i < 60; i++)
    expect(await iceServers(a.credential)).toEqual({ iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] })
  await expect(iceServers(a.credential)).rejects.toThrow("Too many calls just now")
  now += 1_000
  expect(await iceServers(a.credential)).toBeDefined()
})
