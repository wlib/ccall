// The browser's media as far as ccall uses it, minimally: tracks, a peer connection that names mids and follows the
// signaling states, MediaStream and MediaRecorder, getUserMedia, and the SFU behind the Worker's procedures over a
// fetch that a signal aborts, as bruh/rpc's remote calls it

import { serve } from "bruh/rpc"
import type { Description, IceServers, Negotiated, Remote } from "../src/common/api.mts"

let tracks = 0

export class FakeTrack extends EventTarget {
  id = `track-${++tracks}`
  kind: "audio" | "video"
  deviceId: string
  enabled = true
  readyState: MediaStreamTrackState = "live"
  constructor(kind: "audio" | "video", deviceId = `${kind}-default`) {
    super()
    this.kind = kind
    this.deviceId = deviceId
  }
  getSettings() {
    return { deviceId: this.deviceId }
  }
  /** As the page stops it: no event */
  stop() {
    this.readyState = "ended"
  }
  /** As its device going away ends it */
  end() {
    this.readyState = "ended"
    this.dispatchEvent(new Event("ended"))
  }
}

export class FakeTransceiver {
  mid: string | null = null
  direction: RTCRtpTransceiverDirection
  isStopped = false
  sender: { track: FakeTrack | null; replaceTrack(track: FakeTrack | null): Promise<void> }
  receiver = { track: new FakeTrack("video", "remote") }
  constructor(track: FakeTrack | null, direction: RTCRtpTransceiverDirection, mid?: string) {
    this.direction = direction
    this.mid = mid ?? null
    this.sender = {
      track,
      async replaceTrack(next) {
        this.track = next
      }
    }
  }
  stop() {
    this.isStopped = true
    this.direction = "stopped" as RTCRtpTransceiverDirection
  }
}

const invalid = (what: string) => new DOMException(what, "InvalidStateError")

export class FakePeerConnection extends EventTarget {
  /** Every one made, in order */
  static made: FakePeerConnection[] = []
  /** The gathering state new ones start in: "complete" unless a test holds gathering */
  static gathering: RTCIceGatheringState = "complete"

  config: RTCConfiguration
  connectionState: RTCPeerConnectionState = "new"
  iceGatheringState = FakePeerConnection.gathering
  signalingState: RTCSignalingState = "stable"
  localDescription: Description | null = null
  remoteDescription: Description | null = null
  transceivers: FakeTransceiver[] = []
  #mids = 0

  constructor(config: RTCConfiguration = {}) {
    super()
    this.config = config
    FakePeerConnection.made.push(this)
  }
  get isClosed() {
    return this.signalingState === "closed"
  }
  #check() {
    if (this.isClosed) throw invalid("The connection is closed")
  }
  addTransceiver(track: FakeTrack, init: RTCRtpTransceiverInit = {}) {
    this.#check()
    const transceiver = new FakeTransceiver(track, init.direction ?? "sendrecv")
    this.transceivers.push(transceiver)
    return transceiver
  }
  getTransceivers() {
    return [...this.transceivers]
  }
  async createOffer(): Promise<Description> {
    this.#check()
    return { type: "offer", sdp: "offer" }
  }
  async createAnswer(): Promise<Description> {
    this.#check()
    if (this.signalingState !== "have-remote-offer") throw invalid("Nothing to answer")
    return { type: "answer", sdp: "answer" }
  }
  async setLocalDescription(description: Description) {
    this.#check()
    if (description.type === "offer") {
      if (this.signalingState !== "stable" && this.signalingState !== "have-local-offer")
        throw invalid(`An offer in ${this.signalingState}`)
      for (const transceiver of this.transceivers) transceiver.mid ??= `local-${this.#mids++}`
      this.signalingState = "have-local-offer"
    } else {
      if (this.signalingState !== "have-remote-offer") throw invalid("An answer to nothing")
      this.signalingState = "stable"
    }
    this.localDescription = description
  }
  /** An offer's sdp is "mids" and the mids it adds, as the fake SFU writes it */
  async setRemoteDescription(description: Description) {
    this.#check()
    if (description.type === "offer") {
      // As browsers do, an offer in have-local-offer rolls the local one back
      for (const mid of description.sdp.split(" ").slice(1))
        if (!this.transceivers.some(transceiver => transceiver.mid === mid))
          this.transceivers.push(new FakeTransceiver(null, "recvonly", mid))
      this.signalingState = "have-remote-offer"
    } else {
      if (this.signalingState !== "have-local-offer") throw invalid("An answer to nothing")
      this.signalingState = "stable"
    }
    this.remoteDescription = description
  }
  close() {
    this.signalingState = "closed"
    this.connectionState = "closed"
  }
  /** ICE gathering finishing */
  gather() {
    this.iceGatheringState = "complete"
    this.dispatchEvent(new Event("icegatheringstatechange"))
  }
  /** The connection failing, as when the network goes */
  fail() {
    this.connectionState = "failed"
    this.dispatchEvent(new Event("connectionstatechange"))
  }
}

export class FakeMediaStream {
  tracks: FakeTrack[]
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = tracks
  }
  getTracks() {
    return [...this.tracks]
  }
}

export class FakeMediaRecorder extends EventTarget {
  static made: FakeMediaRecorder[] = []
  stream: FakeMediaStream
  state: RecordingState = "inactive"
  mimeType = "video/webm"
  constructor(stream: FakeMediaStream) {
    super()
    this.stream = stream
    FakeMediaRecorder.made.push(this)
  }
  start() {
    this.state = "recording"
  }
  /** Gives the last data, then stops, each a task later, as a browser does */
  stop() {
    if (this.state === "inactive") throw invalid("Not recording")
    this.state = "inactive"
    setTimeout(() => {
      this.dispatchEvent(
        Object.assign(new Event("dataavailable"), { data: new Blob(["webm"], { type: "video/webm" }) })
      )
      this.dispatchEvent(new Event("stop"))
    })
  }
}

/** getUserMedia over fake devices, each kind's default or the one asked for exactly, a track per ask */
export const fakeMediaDevices = () => {
  const asked: MediaStreamConstraints[] = []
  const given: FakeTrack[] = []
  const deviceOf = (constraint: boolean | MediaTrackConstraints | undefined) =>
    typeof constraint === "object"
      ? ((constraint.deviceId as { exact?: string } | undefined)?.exact ?? undefined)
      : undefined
  const mediaDevices = Object.assign(new EventTarget(), {
    getUserMedia: async (constraints: MediaStreamConstraints) => {
      asked.push(constraints)
      const tracks = (["audio", "video"] as const).flatMap(kind =>
        constraints[kind]
          ? [new FakeTrack(kind, deviceOf(constraints[kind]) ?? `${kind}-default`)]
          : []
      )
      given.push(...tracks)
      return new FakeMediaStream(tracks)
    },
    enumerateDevices: async () => []
  })
  return { mediaDevices, asked, given }
}

/** A promise to settle by hand */
export const deferred = <T = void,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)))
  return { promise, resolve, reject }
}

type Procedure = (...args: any[]) => unknown

/**
 * The SFU behind the Worker's procedures, answering as Cloudflare's does: a push is answered, a pull is offered
 * with a new mid for each remote, a close is answered. `procedures` can be replaced to fail or hold a call
 */
export const fakeSfu = () => {
  let sessions = 0
  let mids = 0
  /** Every call that reached the SFU, in order */
  const calls: { name: string; args: any[] }[] = []
  const standard = {
    open: async () => ({ session: `s${++sessions}` }),
    push: async (
      _session: string,
      _offer: Description,
      tracks: { mid: string; name: string }[]
    ): Promise<Negotiated> => ({
      description: { type: "answer", sdp: "answer" },
      renegotiate: false,
      tracks: tracks.map(({ mid, name }) => ({ mid, name }))
    }),
    pull: async (_session: string, remotes: Remote[]): Promise<Negotiated> => {
      const tracks = remotes.map(({ session, name }) => ({ mid: `pulled-${mids++}`, session, name }))
      return {
        description: { type: "offer", sdp: ["mids", ...tracks.map(({ mid }) => mid)].join(" ") },
        renegotiate: true,
        tracks
      }
    },
    renegotiate: async () => {},
    close: async (_session: string, closed: string[], offer?: Description): Promise<Negotiated> => ({
      description: offer && { type: "answer", sdp: "answer" },
      renegotiate: false,
      tracks: closed.map(mid => ({ mid, name: mid }))
    })
  }
  const procedures: Record<string, Procedure> = { ...standard }
  const served = serve(procedures, { base: "/c/room/sfu" })

  /** fetch as bruh/rpc calls it, aborted by its signal like the platform's */
  const fetch = (input: RequestInfo | URL, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      const { signal } = init
      if (signal?.aborted) return reject(signal.reason)
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
      const name = String(input).split("/").pop()!
      const args = JSON.parse(String(init.body))
      calls.push({ name, args })
      // Served as the Worker serves them, with anything else thrown answered as a 502
      Promise.resolve()
        .then(() => served(new Request(new URL(String(input), "https://ccall.test"), { ...init, signal: undefined })))
        .then(resolve, error => resolve(new Response(String(error?.message ?? error), { status: 502 })))
    })

  return { calls, procedures, standard, fetch: fetch as typeof globalThis.fetch }
}

let credentials = 0

/** The Worker's iceServers procedure, each answer with new TURN credentials for `ttl` seconds, or none for null */
export const fakeTurn = (ttl: number | null = 60 * 60 * 24) => {
  const answers: IceServers[] = []
  const fetch = async (): Promise<IceServers> => {
    const answer: IceServers = {
      iceServers: [
        { urls: ["stun:stun.cloudflare.com:3478"] },
        { urls: ["turn:turn.cloudflare.com:3478"], username: "turn", credential: `c${++credentials}` }
      ],
      ...(ttl !== null && { ttl })
    }
    answers.push(answer)
    return answer
  }
  return { answers, fetch }
}

/** The credential a peer connection was made with */
export const credentialOf = (pc: FakePeerConnection) =>
  pc.config.iceServers?.find(server => server.credential)?.credential

/** Puts the fakes in place of the platform's */
export const installMedia = () => {
  FakePeerConnection.made = []
  FakePeerConnection.gathering = "complete"
  FakeMediaRecorder.made = []
  const devices = fakeMediaDevices()
  Object.assign(globalThis, {
    RTCPeerConnection: FakePeerConnection,
    MediaStream: FakeMediaStream,
    MediaRecorder: FakeMediaRecorder
  })
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: devices.mediaDevices, onLine: true }
  })
  return devices
}

/** Lets promises and the reactive effects they start run out, as several tasks pass */
export const settle = async (tasks = 5) => {
  for (let i = 0; i < tasks; i++) await new Promise(resolve => setTimeout(resolve))
}
