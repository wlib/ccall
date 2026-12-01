// The mesh, over fakes of WebRTC, getUserMedia and MediaRecorder and a relay that keeps each sender's order: any
// interleaving of tracks, deliveries, and failures ends with every pair connected to each other's certificate,
// sending what each means to; colliding offers resolve; a description whose fingerprint was swapped, or signed with
// another secret, is refused and shown; and the call around it joins only with a key, follows the inputs, closes
// with the membership, and asks for fresh TURN credentials

import { afterEach, expect, vi } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { r, runIn, Scope } from "bruh/reactive"
import type { Kind, RoomState } from "../src/common/room.mts"
import { call } from "../src/browser/call.mts"
import type { Identity, Room } from "../src/browser/connection.mts"
import { inputs as makeInputs } from "../src/browser/inputs.mts"
import { freshIceServers, mesh, type Signal } from "../src/browser/media.mts"
import { recorder } from "../src/browser/recording.mts"
import { keyOf, newSecret } from "../src/browser/secret.mts"
import {
  credentialOf,
  deferred,
  FakeMediaRecorder,
  FakePeerConnection,
  FakeTrack,
  fakeTurn,
  installMedia,
  settle
} from "./browser-fakes.mts"

const KINDS = ["video", "audio"] as const

afterEach(() => {
  vi.useRealTimers()
})

//#region The mesh

/** Waits a moment of real time, as WebCrypto answers off the main thread */
const moment = () => new Promise(resolve => setTimeout(resolve, 2))

/**
 * A mesh for each peer, with its own secret, over a relay that delivers when told, keeping each sender's order to
 * each receiver, and that may change what it passes on. Each mesh's ICE servers name it, so its connections can be
 * told apart from the others'
 */
const world = (
  secrets: Record<string, string>,
  {
    tamper = (signal: Signal) => signal,
    isDropped = (_signal: Signal) => false,
    patience = 50
  }: {
    tamper?: (signal: Signal) => Signal
    isDropped?: (signal: Signal) => boolean
    patience?: number
  } = {}
) => {
  installMedia()
  const queue: { from: string; to: string; data: unknown }[] = []
  const asked: string[] = []
  const meshes = Object.fromEntries(
    Object.entries(secrets).map(([me, secret]) => [
      me,
      mesh({
        room: "room",
        me,
        key: keyOf(secret),
        iceServers: async () => {
          asked.push(me)
          return [{ urls: `stun:${me}` }]
        },
        signal: (to, signal) =>
          void (isDropped(signal) || queue.push({ from: me, to, data: JSON.parse(JSON.stringify(tamper(signal))) })),
        patience
      })
    ])
  )
  const ids = Object.keys(secrets)
  for (const id of ids) meshes[id].peers(ids)

  /** Delivers the next signal of one pair, chosen by `pick` among those with any waiting */
  const deliver = (pick = 0) => {
    const pairs = [...new Set(queue.map(({ from, to }) => `${from} ${to}`))]
    if (!pairs.length) return
    const pair = pairs[pick % pairs.length]
    const [{ from, to, data }] = queue.splice(
      queue.findIndex(({ from, to }) => `${from} ${to}` === pair),
      1
    )
    meshes[to].hear(from, data)
  }

  /** Delivers everything as it comes, until nothing more comes for a while */
  const drain = async () => {
    for (let quiet = 0; quiet < 5; ) {
      await moment()
      if (!queue.length) quiet++
      else {
        quiet = 0
        while (queue.length) deliver()
      }
    }
  }

  const ownerOf = (pc: FakePeerConnection) => String(pc.config.iceServers?.[0]?.urls).replace("stun:", "")
  const open = (me: string) => FakePeerConnection.made.filter(pc => ownerOf(pc) === me && !pc.isClosed)

  /** The connections between two peers, each on its own side, where they're talking to each other's certificate */
  const between = (a: string, b: string) => {
    for (const x of open(a)) for (const y of open(b)) if (x.dtls(y)) return [x, y] as const
  }

  return { meshes, queue, asked, deliver, drain, open, between }
}

type World = ReturnType<typeof world>

/** What each peer means to send, by kind */
type Sending = Record<string, Partial<Record<Kind, FakeTrack>>>

/**
 * Every pair is connected, each to the other's certificate, stable, and each receives a track of each kind the other
 * sends, on a sender that holds the other's current track
 */
const expectConnected = ({ meshes, open, between }: World, sending: Sending) => {
  const ids = Object.keys(meshes)
  for (const a of ids) {
    expect(open(a)).toHaveLength(ids.length - 1)
    for (const b of ids) {
      if (a === b) continue
      const pair = between(a, b)
      expect(pair, `${a} and ${b} are connected`).toBeDefined()
      const [x, y] = pair!
      expect([x.signalingState, y.signalingState]).toEqual(["stable", "stable"])
      const sent = y.senders.filter(({ track }) => track)
      expect(sent.map(({ track }) => track).sort()).toEqual(Object.values(sending[b]).sort())
      expect(sent.every(({ id }) => x.received.has(id))).toBe(true)
      const link = meshes[a].link(b)
      expect(link.status.peek()).not.toBe("not verified")
      expect(link.tracks.peek().map(({ kind }) => kind).sort()).toEqual(
        Object.keys(sending[b]).sort()
      )
    }
  }
}

const action = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant("send" as const), who: fc.nat(), track: fc.constantFrom(...KINDS) })
  },
  { weight: 6, arbitrary: fc.record({ kind: fc.constant("deliver" as const), pick: fc.nat() }) },
  { weight: 2, arbitrary: fc.constant({ kind: "wait" as const }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("fail" as const), who: fc.nat() }) }
)

test.prop([fc.integer({ min: 2, max: 4 }), fc.array(action, { maxLength: 30 })], { numRuns: 40 })(
  "after any interleaving of tracks sent and replaced, signals delivered, and connections failing, every pair ends connected to each other's certificate, receiving what the other sends",
  async (count, actions) => {
    const secret = newSecret()
    const ids = ["a", "b", "c", "d"].slice(0, count)
    const setup = world(Object.fromEntries(ids.map(id => [id, secret])))
    const sending: Sending = Object.fromEntries(ids.map(id => [id, {}]))
    for (const step of actions) {
      if (step.kind === "send") {
        const who = ids[step.who % ids.length]
        const track = new FakeTrack(step.track)
        sending[who][step.track] = track
        setup.meshes[who].send(step.track, track as never)
      } else if (step.kind === "deliver") setup.deliver(step.pick)
      else if (step.kind === "wait") await moment()
      else {
        const pc = setup.open(ids[step.who % ids.length])[0]
        pc?.become("failed")
      }
    }
    await setup.drain()
    expectConnected(setup, sending)
  }
)

test("offers that cross resolve: the impolite side ignores the polite one's, which rolls its own back and answers", async () => {
  const secret = newSecret()
  // Patient enough that no offer is made again meanwhile
  const setup = world({ a: secret, b: secret }, { patience: 10_000 })
  const sending: Sending = { a: { video: new FakeTrack("video") }, b: { audio: new FakeTrack("audio") } }
  setup.meshes.a.send("video", sending.a.video as never)
  setup.meshes.b.send("audio", sending.b.audio as never)
  // Both offer before hearing anything
  await vi.waitFor(() => expect(setup.open("a").concat(setup.open("b")).map(({ offers }) => offers)).toEqual([1, 1]))
  await setup.drain()
  expectConnected(setup, sending)
  // "a" is polite: it rolled its offer back to answer "b"'s, which "b" heard first; "b" ignored "a"'s
  const [x, y] = setup.between("a", "b")!
  expect(x.remotes[0].type).toBe("offer")
  expect(y.remotes[0].type).toBe("answer")
})

test.prop([fc.constantFrom("swapped", "secret")])(
  "a description whose fingerprint the relay swapped, or one signed with another secret, is never taken, and its refusal is shown on both sides",
  async how => {
    const evil = "a=fingerprint:sha-256 EE:EE:EE"
    const setup =
      how === "swapped"
        ? (() => {
            const secret = newSecret()
            return world(
              { a: secret, b: secret },
              {
                tamper: signal =>
                  "description" in signal
                    ? {
                        ...signal,
                        description: {
                          ...signal.description,
                          sdp: signal.description.sdp.replace(/a=fingerprint:.*/, evil)
                        }
                      }
                    : signal
              }
            )
          })()
        : world({ a: newSecret(), b: newSecret() })
    setup.meshes.a.send("video", new FakeTrack("video") as never)
    setup.meshes.b.send("video", new FakeTrack("video") as never)
    await setup.drain()
    // Whichever side hears a description first refuses it, and tells the other, which shows it too
    for (const link of [setup.meshes.a.link("b"), setup.meshes.b.link("a")]) {
      expect(link.status.peek()).toBe("not verified")
      expect(link.tracks.peek()).toEqual([])
    }
    for (const pc of FakePeerConnection.made) {
      expect(pc.remotes).toEqual([])
      expect(pc.candidates).toEqual([])
    }
  }
)

test.prop([fc.constantFrom("offer", "answer"), fc.nat(3)], { numRuns: 12 })(
  "a description the relay dropped, or several, is made again once the offer has waited long enough, and the pair connects",
  async (type, drops) => {
    const secret = newSecret()
    let dropped = 0
    const setup = world(
      { a: secret, b: secret },
      { isDropped: signal => "description" in signal && signal.description.type === type && dropped++ <= drops }
    )
    const sending: Sending = { a: { video: new FakeTrack("video") }, b: {} }
    setup.meshes.a.send("video", sending.a.video as never)
    await vi.waitFor(
      async () => {
        await setup.drain()
        expectConnected(setup, sending)
      },
      { timeout: 3_000 }
    )
    // At least one was dropped; the rest may never be sent, as the other side's own offer can settle the pair first
    expect(dropped).toBeGreaterThan(0)
  }
)

test("a device switched replaces the track in place on every connection, renegotiating nothing", async () => {
  const secret = newSecret()
  const setup = world({ a: secret, b: secret, c: secret })
  const camera = new FakeTrack("video")
  setup.meshes.a.send("video", camera as never)
  await setup.drain()
  const offers = FakePeerConnection.made.map(({ offers }) => offers)
  const received = setup.meshes.b.link("a").tracks.peek()

  const another = new FakeTrack("video", "camera-2")
  setup.meshes.a.send("video", another as never)
  // Nothing for a kind is nothing new
  setup.meshes.a.send("audio", undefined)
  await setup.drain()
  expect(FakePeerConnection.made.map(({ offers }) => offers)).toEqual(offers)
  expect(setup.meshes.b.link("a").tracks.peek()).toEqual(received)
  expectConnected(setup, { a: { video: another }, b: {}, c: {} })
})

test("a peer leaving has its connection closed, and closing the mesh closes every connection", async () => {
  const secret = newSecret()
  const setup = world({ a: secret, b: secret, c: secret })
  setup.meshes.a.send("audio", new FakeTrack("audio") as never)
  await setup.drain()
  const [toB] = setup.between("a", "b")!
  setup.meshes.a.peers(["a", "c"])
  expect(toB.isClosed).toBe(true)
  expect(setup.meshes.a.link("b").status.peek()).toBe("gone")
  expect(setup.meshes.a.link("b").tracks.peek()).toEqual([])
  expect(setup.open("a")).toHaveLength(1)

  for (const id of ["a", "b", "c"]) setup.meshes[id].close()
  expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)
  // Closed, it connects to no one again
  setup.meshes.a.peers(["a", "b", "c"])
  await settle()
  expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)
})

test("a connection that fails restarts ICE with servers asked for anew, renegotiates, and shows it's reconnecting until it's back", async () => {
  const secret = newSecret()
  const setup = world({ a: secret, b: secret })
  setup.meshes.a.send("video", new FakeTrack("video") as never)
  await setup.drain()
  const [x] = setup.between("a", "b")!
  expect(setup.meshes.a.link("b").status.peek()).toBe("connecting")
  x.become("connected")
  expect(setup.meshes.a.link("b").status.peek()).toBe("connected")
  const asked = setup.asked.filter(id => id === "a").length
  const offers = x.offers
  x.become("failed")
  await setup.drain()
  expect(setup.asked.filter(id => id === "a")).toHaveLength(asked + 1)
  expect(x.restarts).toBe(1)
  expect(x.offers).toBe(offers + 1)
  expect(x.signalingState).toBe("stable")
  expect(setup.meshes.a.link("b").status.peek()).toBe("reconnecting")
  x.become("connected")
  expect(setup.meshes.a.link("b").status.peek()).toBe("connected")
})

test("what isn't a signal, or comes from no one connected to, is ignored", async () => {
  // "b" is in the room, but nothing it sends is delivered here
  const setup = world({ a: newSecret() })
  setup.meshes.a.peers(["a", "b"])
  for (const junk of [null, 1, "offer", { description: { type: "offer" } }, { candidate: { candidate: 1 } }])
    setup.meshes.a.hear("b", junk)
  setup.meshes.a.hear("stranger", { candidate: { candidate: "candidate:1" } })
  await vi.waitFor(() => expect(setup.queue.length).toBeGreaterThan(0))
  await settle()
  const [pc] = FakePeerConnection.made
  expect([pc.remotes, pc.candidates]).toEqual([[], []])
  expect(pc.signalingState).toBe("have-local-offer")
  expect(setup.meshes.a.link("b").status.peek()).toBe("connecting")
})

//#endregion

//#region ICE servers

test.prop([
  fc.integer({ min: 120, max: 60 * 60 * 24 }),
  fc.array(fc.integer({ min: 0, max: 60 * 60 * 30 }), { minLength: 1, maxLength: 6 })
])(
  "ICE servers are kept until their credentials are within a minute of expiring, and fetched anew after",
  async (ttl, gaps) => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(0)
    const turn = fakeTurn(ttl)
    const iceServers = freshIceServers(turn.fetch)
    let until = -Infinity
    let fetches = 0
    for (const gap of gaps) {
      vi.setSystemTime(Date.now() + gap * 1_000)
      if (Date.now() >= until) {
        fetches++
        until = Date.now() + ttl * 1_000 - 60_000
      }
      const servers = await iceServers()
      expect(servers).toBe(turn.answers.at(-1)!.iceServers)
      expect(turn.answers).toHaveLength(fetches)
    }
  }
)

test("ICE servers without a TTL, as STUN alone, are fetched for every connection", async () => {
  const turn = fakeTurn(null)
  const iceServers = freshIceServers(turn.fetch)
  await iceServers()
  await iceServers()
  expect(turn.answers).toHaveLength(2)
})

//#endregion

//#region The call: the key, aborts, devices, leaving, TURN

const me: Identity = { peer: "p1", secret: "secret" }

/**
 * A call over a fake room that takes everything, with another peer in it already, and real inputs over fake devices.
 * The other peer never answers, so each connection stays offering
 */
const callSetup = ({ turn = fakeTurn(), isKeyless = false } = {}) => {
  const devices = installMedia()
  const state = r<RoomState>({ peers: { p2: { name: "Bo" } } })
  const proposed: string[] = []
  const signalled: { to: string; data: unknown }[] = []
  const identity = r<Identity | undefined>(me)
  const room: Pick<Room, "decided" | "identity" | "propose" | "signal" | "signals"> = {
    decided: state,
    identity,
    propose: async command => {
      proposed.push(command.kind)
      if (command.kind === "join")
        state.value = { peers: { ...state.peek().peers, [me.peer]: { name: command.name } } }
      return { kind: "accepted" }
    },
    signal: (to, data) => void signalled.push({ to, data }),
    signals: () => () => {}
  }
  const scope = new Scope(null)
  const isWanted = r(false)
  const { inputs, recording, inCall } = runIn(scope, () => {
    const inputs = makeInputs()
    const recording = recorder(() =>
      [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(track => track !== undefined)
    )
    const inCall = call({
      id: "room",
      room,
      inputs,
      name: r("Ada"),
      isWanted,
      iceServers: freshIceServers(turn.fetch),
      key: isKeyless ? undefined : keyOf(newSecret())
    })
    return { inputs, recording, inCall }
  })
  return { devices, turn, state, proposed, signalled, scope, isWanted, identity, inputs, recording, inCall }
}

const sending = (pc: FakePeerConnection) => pc.senders.map(({ track }) => track).filter(track => track)

test("a page without the room's key never joins, and connects to no one", async () => {
  const setup = callSetup({ isKeyless: true })
  await setup.inputs.start()
  setup.isWanted.value = true
  await settle()
  expect(setup.proposed).toEqual([])
  expect(setup.inCall.media.peek()).toBeUndefined()
  expect(FakePeerConnection.made).toEqual([])
  setup.scope.dispose()
})

test("leaving while the call waits for ICE servers closes everything and makes no connection after", async () => {
  const held = deferred<void>()
  const reached = deferred<void>()
  const turn = fakeTurn()
  const fetch = turn.fetch
  turn.fetch = async () => {
    reached.resolve()
    await held.promise
    return fetch()
  }
  const setup = callSetup({ turn })
  await setup.inputs.start()
  setup.isWanted.value = true
  await reached.promise
  setup.isWanted.value = false
  await settle()
  held.resolve()
  await settle()
  expect(FakePeerConnection.made).toEqual([])
  expect(setup.inCall.media.peek()).toBeUndefined()
  expect(setup.signalled).toEqual([])
  setup.scope.dispose()
})

test("joining sends the camera and microphone to each peer with a signed offer, and a camera that's unplugged is replaced in place from the default", async () => {
  const setup = callSetup()
  setup.inputs.camera.chosen.value = "camera-2"
  await setup.inputs.start()
  setup.isWanted.value = true
  await vi.waitFor(() => expect(setup.signalled.some(({ data }) => Object(data).description)).toBe(true))
  const [pc] = FakePeerConnection.made
  const camera = setup.inputs.camera.track.peek() as unknown as FakeTrack
  expect(camera.deviceId).toBe("camera-2")
  expect(sending(pc)).toEqual(expect.arrayContaining([camera, setup.inputs.microphone.track.peek()]))
  expect(setup.signalled[0]).toMatchObject({ to: "p2", data: { description: { type: "offer" }, mac: expect.any(String) } })
  const offers = pc.offers

  camera.end()
  await vi.waitFor(() => expect(sending(pc)).toContain(setup.inputs.camera.track.peek()))
  const replacement = setup.inputs.camera.track.peek() as unknown as FakeTrack
  expect(replacement).not.toBe(camera)
  expect(replacement.deviceId).toBe("video-default")
  // In place: no renegotiation
  await settle()
  expect(pc.offers).toBe(offers)
  setup.scope.dispose()
})

test("leaving while recording stops the camera, the microphone and the recorder, and the recording can be saved", async () => {
  const setup = callSetup()
  // What App's Leave disposes: the scope that holds the capture and recording
  const capture = new Scope(null)
  const { inputs, recording } = runIn(capture, () => {
    const inputs = makeInputs()
    return {
      inputs,
      recording: recorder(() =>
        [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(track => track !== undefined)
      )
    }
  })
  await inputs.start()
  recording.start()
  expect(recording.state.peek()).toBe("recording")
  const [recorded] = FakeMediaRecorder.made
  expect(recorded.stream.getTracks()).toHaveLength(2)

  capture.dispose()
  expect(setup.devices.given).toHaveLength(2)
  expect(setup.devices.given.every(track => track.readyState === "ended")).toBe(true)
  expect(recorded.state).toBe("inactive")
  await settle()
  expect(recording.state.peek()).toBe("inactive")
  expect(recording.url.peek()).toMatch(/^blob:/)
  setup.scope.dispose()
})

test("rejoining once the TURN credentials are stale connects with fresh ones, within their TTL with the same, and a connection that fails restarts with fresh ones", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(0)
  const setup = callSetup({ turn: fakeTurn(60 * 60) })
  await setup.inputs.start()

  const join = async () => {
    const made = FakePeerConnection.made.length
    setup.isWanted.value = true
    await vi.waitFor(() => expect(FakePeerConnection.made).toHaveLength(made + 1))
    return credentialOf(FakePeerConnection.made.at(-1)!)
  }
  const leave = async () => {
    setup.isWanted.value = false
    await settle()
  }

  const first = await join()
  await leave()
  expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)
  vi.setSystemTime(30 * 60 * 1_000)
  expect(await join()).toBe(first)
  await leave()
  vi.setSystemTime(60 * 60 * 1_000)
  const fresh = await join()
  expect(fresh).not.toBe(first)
  expect(setup.turn.answers).toHaveLength(2)

  vi.setSystemTime(2 * 60 * 60 * 1_000)
  const pc = FakePeerConnection.made.at(-1)!
  pc.become("failed")
  await vi.waitFor(() => expect(pc.restarts).toBe(1))
  expect(credentialOf(pc)).not.toBe(fresh)
  setup.scope.dispose()
})

test("a camera chosen while the call is connecting is the one sent", async () => {
  const held = deferred<void>()
  const turn = fakeTurn()
  const fetch = turn.fetch
  turn.fetch = async () => {
    await held.promise
    return fetch()
  }
  const setup = callSetup({ turn })
  await setup.inputs.start()
  const first = setup.inputs.camera.track.peek()
  setup.isWanted.value = true
  await settle()
  setup.inputs.camera.chosen.value = "camera-2"
  await vi.waitFor(() => expect(setup.inputs.camera.track.peek()).not.toBe(first))
  held.resolve()
  await vi.waitFor(() => expect(FakePeerConnection.made).toHaveLength(1))
  const [pc] = FakePeerConnection.made
  await vi.waitFor(() => expect(sending(pc)).toContain(setup.inputs.camera.track.peek()))
  expect(sending(pc)).not.toContain(first)
  setup.scope.dispose()
})

test("the call's connections last as long as the membership: once the room as decided no longer has this peer they're closed, and a new membership connects anew", async () => {
  const setup = callSetup()
  await setup.inputs.start()
  setup.isWanted.value = true
  await vi.waitFor(() => expect(FakePeerConnection.made).toHaveLength(1))
  const [pc] = FakePeerConnection.made
  // The actor drops the peer, as when its socket went while the page still had one open
  setup.state.value = { peers: { p2: { name: "Bo" } } }
  await settle()
  expect(pc.isClosed).toBe(true)
  expect(setup.inCall.media.peek()).toBeUndefined()
  // Joined anew, as the next connection's peer is
  setup.identity.value = { peer: "p1", secret: "another" }
  await vi.waitFor(() => expect(FakePeerConnection.made).toHaveLength(2))
  expect(setup.proposed.filter(kind => kind === "join")).toHaveLength(2)
  setup.scope.dispose()
})

//#endregion
