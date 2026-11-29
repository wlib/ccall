// The browser's media state machine, over fakes of WebRTC, getUserMedia and MediaRecorder and a fake SFU behind
// the Worker's procedures: publishing, a track the SFU fails, a failed negotiation and a failed restart, devices
// replaced and removed, an abort while waiting on the SFU or on ICE, leaving while recording, and TURN credentials
// fresh for each connection

import { afterEach, expect, vi } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { r, runIn, Scope } from "bruh/reactive"
import { remote } from "bruh/rpc"
import type { SfuFunctions } from "../src/common/api.mts"
import type { Kind, RoomState } from "../src/common/room.mts"
import { call } from "../src/browser/call.mts"
import type { Identity, Room } from "../src/browser/connection.mts"
import { inputs as makeInputs } from "../src/browser/inputs.mts"
import { freshIceServers, media } from "../src/browser/media.mts"
import { recorder } from "../src/browser/recording.mts"
import {
  credentialOf,
  deferred,
  FakeMediaRecorder,
  FakePeerConnection,
  FakeTrack,
  fakeSfu,
  fakeTurn,
  installMedia,
  settle
} from "./browser-fakes.mts"

const KINDS = ["video", "audio"] as const

afterEach(() => {
  vi.useRealTimers()
})

/** One media object over the fakes, as a call makes it */
const setup = (turn = fakeTurn()) => {
  const devices = installMedia()
  const sfu = fakeSfu()
  const controller = new AbortController()
  const made = media({
    sfu: remote<SfuFunctions>("/c/room/sfu", {
      fetch: sfu.fetch,
      signal: controller.signal
    }),
    iceServers: freshIceServers(turn.fetch)
  })
  return { devices, sfu, made, turn, controller }
}

const tracksOf = (kinds: readonly Kind[]) =>
  Object.fromEntries(kinds.map(kind => [kind, new FakeTrack(kind)])) as unknown as Partial<
    Record<Kind, MediaStreamTrack>
  >

const namesOf = (sfu: ReturnType<typeof fakeSfu>) =>
  sfu.calls.map(({ name }) => name)

const sending = (pc: FakePeerConnection) =>
  pc.transceivers.filter(({ direction }) => direction === "sendonly")

//#region Publishing

test.prop([fc.subarray([...KINDS])])(
  "publishing opens one session and pushes each track given once, under a name of its kind",
  async kinds => {
    const { sfu, made } = setup()
    const tracks = tracksOf(kinds)
    const publication = await made.publish(tracks)

    expect(namesOf(sfu)).toEqual(kinds.length ? ["open", "push"] : ["open"])
    expect(FakePeerConnection.made).toHaveLength(1)
    const [pc] = FakePeerConnection.made
    expect(pc.config.bundlePolicy).toBe("max-bundle")
    expect(credentialOf(pc)).toBeDefined()
    expect(made.session.peek()).toBe("s1")
    expect(made.error.peek()).toBeUndefined()
    expect(pc.signalingState).toBe("stable")

    const published = publication.tracks.peek()
    expect(published.map(({ kind }) => kind)).toEqual(kinds)
    for (const { kind, name } of published) expect(name).toMatch(new RegExp(`^${kind}-`))
    if (kinds.length) {
      const [, , pushed] = sfu.calls[1].args
      expect(pushed.map(({ name }: { name: string }) => name)).toEqual(published.map(({ name }) => name))
      // Each name goes with the mid of the transceiver sending that kind's track
      expect(pushed.map(({ mid }: { mid: string }) => mid)).toEqual(sending(pc).map(({ mid }) => mid))
    }
    expect(sending(pc).map(({ sender }) => sender.track)).toEqual(kinds.map(kind => tracks[kind]))
  }
)

const failingAttempts = fc
  .subarray([...KINDS], { minLength: 1 })
  .chain(kinds =>
    fc.tuple(fc.constant(kinds), fc.subarray(kinds, { minLength: 1 }), fc.subarray(kinds))
  )

test.prop([failingAttempts])(
  "a track the SFU fails starts over once in a new session, published there if the second try works",
  async ([kinds, first, second]) => {
    const { sfu, made } = setup()
    let attempt = 0
    sfu.procedures.push = async (session, offer, tracks: { mid: string; name: string }[]) => {
      const failing = attempt++ === 0 ? first : second
      const answer = await sfu.standard.push(session, offer, tracks)
      return {
        ...answer,
        tracks: answer.tracks.map(track =>
          failing.some(kind => track.name.startsWith(`${kind}-`))
            ? { ...track, error: "The track failed" }
            : track
        )
      }
    }
    const publishing = made.publish(tracksOf(kinds))

    if (second.length) {
      await expect(publishing).rejects.toThrow("The track failed")
      expect(made.error.peek()).toBeInstanceOf(Error)
      // Nothing is left half negotiated
      expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)
      expect(made.session.peek()).toBeUndefined()
    } else {
      const publication = await publishing
      expect(publication.tracks.peek().map(({ kind }) => kind)).toEqual(kinds)
      expect(made.session.peek()).toBe("s2")
      expect(made.error.peek()).toBeUndefined()
      const [old, current] = FakePeerConnection.made
      expect(old.isClosed).toBe(true)
      expect(current.signalingState).toBe("stable")
    }
    expect(namesOf(sfu)).toEqual(["open", "push", "open", "push"])
  }
)

test("a publication whose negotiation and restart both fail leaves nothing published, and the next change connects anew", async () => {
  const { sfu, made } = setup()
  sfu.procedures.push = async () => {
    throw new Error("The SFU is down")
  }
  await expect(made.publish(tracksOf(KINDS))).rejects.toThrow("The SFU is down")
  expect(FakePeerConnection.made).toHaveLength(2)
  expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)

  // Pulling later starts a new connection and session, and doesn't push what the caller was told wasn't published
  sfu.procedures.push = sfu.standard.push
  const before = sfu.calls.length
  made.want([{ session: "theirs", name: "video-x" }])
  await settle()
  expect(namesOf(sfu).slice(before)).toEqual(["open", "pull", "renegotiate"])
  expect(FakePeerConnection.made).toHaveLength(3)
  expect(made.session.peek()).toBe("s3")
  expect(made.track({ session: "theirs", name: "video-x" }).peek()).toBeDefined()
  expect(made.error.peek()).toBeUndefined()
})

test("a kind whose publishing and restart both fail is published by the next track for it, with what was published before", async () => {
  const { sfu, made } = setup()
  const publication = await made.publish(tracksOf(["video"]))
  sfu.procedures.push = async (session, offer, tracks: { name: string }[]) => {
    if (tracks.some(({ name }) => name.startsWith("audio-"))) throw new Error("No audio today")
    return sfu.standard.push(session, offer, tracks as never)
  }
  await expect(publication.replace("audio", new FakeTrack("audio") as never)).rejects.toThrow(
    "No audio today"
  )
  expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)
  expect(publication.tracks.peek()).toEqual([])

  sfu.procedures.push = sfu.standard.push
  const microphone = new FakeTrack("audio")
  await publication.replace("audio", microphone as never)
  expect(publication.tracks.peek().map(({ kind }) => kind)).toEqual(["video", "audio"])
  const pc = FakePeerConnection.made.at(-1)!
  expect(pc.isClosed).toBe(false)
  expect(sending(pc).map(({ sender }) => sender.track)).toContain(microphone)
  expect(made.error.peek()).toBeUndefined()
})

//#endregion

//#region Devices

test.prop([
  fc.subarray([...KINDS]),
  fc.array(fc.tuple(fc.constantFrom(...KINDS), fc.boolean()), { maxLength: 8 })
])(
  "a device chosen anew replaces its kind's track in place, a removed one leaves it published, and a new kind is pushed",
  async (initial, changes) => {
    const { sfu, made } = setup()
    const given = tracksOf(initial)
    const publication = await made.publish(given)
    const last = new Map<Kind, unknown>(initial.map(kind => [kind, given[kind]]))
    const order: Kind[] = [...initial]
    let pushes = initial.length ? 1 : 0
    for (const [kind, isTrack] of changes) {
      const track = isTrack ? new FakeTrack(kind) : undefined
      await publication.replace(kind, track as never)
      if (!track) continue
      if (!last.has(kind)) {
        pushes++
        order.push(kind)
      }
      last.set(kind, track)
    }
    expect(namesOf(sfu).filter(name => name === "push")).toHaveLength(pushes)
    expect(namesOf(sfu).filter(name => name === "open")).toHaveLength(1)
    expect(publication.tracks.peek().map(({ kind }) => kind)).toEqual(order)
    const [pc] = FakePeerConnection.made
    expect(sending(pc).map(({ sender }) => sender.track)).toEqual(order.map(kind => last.get(kind)))
  }
)

//#endregion

//#region The call: aborts, devices, leaving, TURN

const me: Identity = { peer: "p1", secret: "secret" }

/** A call over a fake room that takes everything, with real inputs over fake devices */
const callSetup = (turn = fakeTurn()) => {
  const devices = installMedia()
  const sfu = fakeSfu()
  vi.stubGlobal("fetch", sfu.fetch)
  const state = r<RoomState>({ peers: {} })
  const told: { session: string; tracks: { kind: Kind; name: string }[] }[] = []
  const identity = r<Identity | undefined>(me)
  const room: Pick<Room, "decided" | "identity" | "propose"> = {
    decided: state,
    identity,
    propose: async command => {
      if (command.kind === "join")
        state.value = { peers: { ...state.peek().peers, [me.peer]: { name: command.name, tracks: [] } } }
      if (command.kind === "tracks") told.push({ session: command.session, tracks: command.tracks })
      return { kind: "accepted" }
    }
  }
  const scope = new Scope(null)
  const isWanted = r(false)
  const { inputs, recording, inCall } = runIn(scope, () => {
    const inputs = makeInputs()
    const recording = recorder(() =>
      [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(
        track => track !== undefined
      )
    )
    const inCall = call({
      id: "room",
      room,
      inputs,
      name: r("Ada"),
      isWanted,
      iceServers: freshIceServers(turn.fetch)
    })
    return { inputs, recording, inCall }
  })
  return { devices, sfu, turn, told, state, scope, isWanted, identity, inputs, recording, inCall }
}

test.prop([fc.constantFrom("iceServers", "open", "push")], { numRuns: 6 })(
  "leaving while the call waits on the SFU or for ICE servers closes everything and asks nothing more",
  async waitingOn => {
    const held = deferred<void>()
    const reached = deferred<void>()
    const hold =
      <A extends unknown[], T>(f: (...args: A) => Promise<T>) =>
      async (...args: A) => {
        reached.resolve()
        await held.promise
        return f(...args)
      }
    const turn = fakeTurn()
    if (waitingOn === "iceServers") turn.fetch = hold(turn.fetch)
    const setup = callSetup(turn)
    if (waitingOn !== "iceServers")
      setup.sfu.procedures[waitingOn] = hold(setup.sfu.standard[waitingOn] as never)
    await setup.inputs.start()
    setup.isWanted.value = true
    await reached.promise
    const made = FakePeerConnection.made.length
    const asked = setup.sfu.calls.length

    setup.isWanted.value = false
    await settle()
    held.resolve()
    await settle()

    expect(setup.sfu.calls).toHaveLength(asked)
    expect(FakePeerConnection.made).toHaveLength(made)
    expect(FakePeerConnection.made.every(pc => pc.isClosed)).toBe(true)
    expect(setup.inCall.media.peek()).toBeUndefined()
    expect(setup.inCall.status.peek()).toBe("")
    setup.scope.dispose()
  }
)

test("leaving while ICE candidates are gathered closes the connection and pushes nothing", async () => {
  const setup = callSetup()
  FakePeerConnection.gathering = "gathering"
  await setup.inputs.start()
  setup.isWanted.value = true
  await vi.waitFor(() => expect(FakePeerConnection.made[0]?.localDescription).toBeTruthy())
  const [pc] = FakePeerConnection.made

  setup.isWanted.value = false
  await settle()
  pc.gather()
  await settle()

  expect(setup.sfu.calls.map(({ name }) => name)).toEqual(["open"])
  expect(pc.isClosed).toBe(true)
  expect(FakePeerConnection.made).toHaveLength(1)
  setup.scope.dispose()
})

test("joining publishes the camera and microphone and tells the room, and a camera that's unplugged is replaced in place from the default", async () => {
  const setup = callSetup()
  setup.inputs.camera.chosen.value = "camera-2"
  await setup.inputs.start()
  setup.isWanted.value = true
  await vi.waitFor(() => expect(setup.told).toHaveLength(1))
  expect(setup.told[0].session).toBe("s1")
  expect(setup.told[0].tracks.map(({ kind }) => kind).sort()).toEqual(["audio", "video"])
  const [pc] = FakePeerConnection.made
  const camera = setup.inputs.camera.track.peek() as unknown as FakeTrack
  expect(camera.deviceId).toBe("camera-2")
  const asked = setup.sfu.calls.length

  camera.end()
  await vi.waitFor(() =>
    expect(sending(pc).map(({ sender }) => sender.track)).toContain(
      setup.inputs.camera.track.peek()
    )
  )
  const replacement = setup.inputs.camera.track.peek() as unknown as FakeTrack
  expect(replacement).not.toBe(camera)
  expect(replacement.deviceId).toBe("video-default")
  // In place: no renegotiation, and the room isn't told anything new
  expect(setup.sfu.calls).toHaveLength(asked)
  expect(setup.told).toHaveLength(1)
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
        [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(
          track => track !== undefined
        )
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

test("rejoining once the TURN credentials are stale connects with fresh ones, and within their TTL with the same", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(0)
  const setup = callSetup(fakeTurn(60 * 60))
  await setup.inputs.start()

  const join = async () => {
    setup.isWanted.value = true
    const made = FakePeerConnection.made.length
    await vi.waitFor(() => expect(FakePeerConnection.made).toHaveLength(made + 1))
    await vi.waitFor(() => expect(setup.inCall.media.peek()?.session.peek()).toBeDefined())
    return credentialOf(FakePeerConnection.made.at(-1)!)
  }
  const leave = async () => {
    setup.isWanted.value = false
    await settle()
  }

  const first = await join()
  await leave()
  vi.setSystemTime(30 * 60 * 1_000)
  expect(await join()).toBe(first)
  await leave()
  vi.setSystemTime(60 * 60 * 1_000)
  const fresh = await join()
  expect(fresh).not.toBe(first)
  expect(setup.turn.answers).toHaveLength(2)

  // A connection that fails after its credentials expire starts over with fresh ones too
  vi.setSystemTime(2 * 60 * 60 * 1_000)
  FakePeerConnection.made.at(-1)!.fail()
  await vi.waitFor(() => expect(FakePeerConnection.made).toHaveLength(4))
  await vi.waitFor(() => expect(setup.inCall.media.peek()?.session.peek()).toBe("s4"))
  expect(credentialOf(FakePeerConnection.made.at(-1)!)).not.toBe(fresh)
  setup.scope.dispose()
})

//#endregion

test("a camera that changes while the call is publishing, as one granted or chosen in the meantime, is the one published", async () => {
  const held = deferred<void>()
  const reached = deferred<void>()
  const setup = callSetup()
  setup.sfu.procedures.push = async (...args) => {
    reached.resolve()
    await held.promise
    return setup.sfu.standard.push(...args)
  }
  await setup.inputs.start()
  const first = setup.inputs.camera.track.peek()
  setup.isWanted.value = true
  await reached.promise
  // The first tracks are on their way to the SFU when another camera is chosen
  setup.inputs.camera.chosen.value = "camera-2"
  await vi.waitFor(() => expect(setup.inputs.camera.track.peek()).not.toBe(first))
  setup.sfu.procedures.push = setup.sfu.standard.push
  held.resolve()
  const [pc] = FakePeerConnection.made
  await vi.waitFor(() =>
    expect(sending(pc).map(({ sender }) => sender.track)).toContain(setup.inputs.camera.track.peek())
  )
  expect((setup.inputs.camera.track.peek() as unknown as FakeTrack).deviceId).toBe("camera-2")
  setup.scope.dispose()
})

test("the call's SFU session lasts as long as the membership: once the room as decided no longer has this peer, its media is closed, and a new membership opens anew", async () => {
  const setup = callSetup()
  await setup.inputs.start()
  setup.isWanted.value = true
  await vi.waitFor(() => expect(setup.told).toHaveLength(1))
  const [pc] = FakePeerConnection.made
  // The actor drops the peer, as when its socket went while the page still had one open
  setup.state.value = { peers: {} }
  await settle()
  expect(pc.isClosed).toBe(true)
  expect(setup.inCall.media.peek()).toBeUndefined()
  // Joined anew, as the next connection's peer is
  setup.identity.value = { peer: "p1", secret: "another" }
  await vi.waitFor(() => expect(setup.told).toHaveLength(2))
  expect(FakePeerConnection.made).toHaveLength(2)
  setup.scope.dispose()
})
