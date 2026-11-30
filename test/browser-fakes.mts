// The browser's media as far as ccall uses it, minimally: tracks, MediaStream and MediaRecorder, getUserMedia, and a
// peer connection as far as perfect negotiation goes

import type { IceServers } from "../src/common/api.mts"
import type { Kind } from "../src/common/room.mts"
import type { Description } from "../src/browser/media.mts"

let tracks = 0

export class FakeTrack extends EventTarget {
  id = `track-${++tracks}`
  kind: Kind
  deviceId: string
  enabled = true
  readyState: MediaStreamTrackState = "live"
  constructor(kind: Kind, deviceId = `${kind}-default`) {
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

let senders = 0

/** A transceiver's sending half: one per kind, with no track where the other side's offer made it */
export class FakeSender {
  id = `sender-${++senders}`
  kind: Kind
  track: FakeTrack | null
  constructor(kind: Kind, track: FakeTrack | null) {
    this.kind = kind
    this.track = track
  }
  async replaceTrack(track: FakeTrack | null) {
    this.track = track
  }
}

const invalid = (what: string) => new DOMException(what, "InvalidStateError")

let certificates = 0

/**
 * A peer connection as far as perfect negotiation goes. Its signaling states follow the platform's, an offer in
 * have-local-offer rolling the local one back. Its descriptions' sdp is its fingerprint, its senders, and its ICE
 * restarts, a line each, and its data channel's. It fires negotiationneeded while stable whenever what it sends, its
 * channel, or its restarts are more than the last exchange settled, as after addTrack, createDataChannel, restartIce,
 * or a return to stable with something still to send; a
 * track event for each sender the other side's descriptions name; and an ICE candidate after each local description.
 * `dtls()` says whether its remote description names the certificate of the connection it's really talking to
 */
export class FakePeerConnection extends EventTarget {
  /** Every one made, in order */
  static made: FakePeerConnection[] = []

  config: RTCConfiguration
  fingerprint = `a=fingerprint:sha-256 ${(++certificates).toString(16).padStart(2, "0")}:AB:CD`
  connectionState: RTCPeerConnectionState = "new"
  signalingState: RTCSignalingState = "stable"
  localDescription: Description | null = null
  remoteDescription: Description | null = null
  /** Every remote description set, in order */
  remotes: Description[] = []
  senders: FakeSender[] = []
  /** The other side's tracks, by its sender's id */
  received = new Map<string, FakeTrack>()
  candidates: RTCIceCandidateInit[] = []
  restarts = 0
  hasChannel = false
  /** How many offers it made */
  offers = 0
  #settled = ""
  #offered = ""
  #isNeeded = false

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
  #wanted() {
    const sending = this.senders.flatMap(({ id, track }) => (track ? [id] : []))
    return `${sending.join()}/${this.restarts}/${this.hasChannel}`
  }
  #negotiate() {
    if (this.#isNeeded) return
    this.#isNeeded = true
    setTimeout(() => {
      this.#isNeeded = false
      if (!this.isClosed && this.signalingState === "stable" && this.#wanted() !== this.#settled)
        this.dispatchEvent(new Event("negotiationneeded"))
    })
  }
  #sdp() {
    return [
      "v=0",
      this.fingerprint,
      ...this.senders.flatMap(({ id, track }) => (track ? [`a=sender:${track.kind} ${id}`] : [])),
      `a=restarts:${this.restarts}`,
      ...(this.hasChannel ? ["m=application"] : [])
    ].join("\r\n")
  }
  /** Takes in the senders the other side names, as tracks here, and a sender of each kind to send it back on */
  #receive(sdp: string) {
    for (const [, kind, id] of sdp.matchAll(/^a=sender:(audio|video) (\S+)$/gm)) {
      if (this.received.has(id)) continue
      const track = new FakeTrack(kind as Kind, "remote")
      this.received.set(id, track)
      if (!this.senders.some(sender => sender.kind === kind))
        this.senders.push(new FakeSender(kind as Kind, null))
      setTimeout(() => this.dispatchEvent(Object.assign(new Event("track"), { track })))
    }
  }

  addTrack(track: FakeTrack) {
    this.#check()
    const sender =
      this.senders.find(sender => sender.kind === track.kind && !sender.track) ??
      new FakeSender(track.kind, null)
    if (!this.senders.includes(sender)) this.senders.push(sender)
    sender.track = track
    this.#negotiate()
    return sender
  }
  createDataChannel() {
    this.#check()
    this.hasChannel = true
    this.#negotiate()
  }
  getSenders() {
    return [...this.senders]
  }
  getConfiguration() {
    return this.config
  }
  setConfiguration(config: RTCConfiguration) {
    this.#check()
    this.config = config
  }
  restartIce() {
    this.restarts++
    this.#negotiate()
  }
  async setLocalDescription(description?: Description | { type: "rollback" }) {
    this.#check()
    if (description?.type === "rollback") {
      if (this.signalingState !== "have-local-offer") throw invalid(`A rollback in ${this.signalingState}`)
      this.signalingState = "stable"
      this.localDescription = null
      return this.#negotiate()
    }
    const type = description?.type ?? (this.signalingState === "have-remote-offer" ? "answer" : "offer")
    if (type === "offer") {
      if (this.signalingState !== "stable" && this.signalingState !== "have-local-offer")
        throw invalid(`An offer in ${this.signalingState}`)
      this.signalingState = "have-local-offer"
      this.#offered = this.#wanted()
      this.offers++
    } else {
      if (this.signalingState !== "have-remote-offer") throw invalid("An answer to nothing")
      this.signalingState = "stable"
      this.#settled = this.#wanted()
    }
    this.localDescription = { type, sdp: this.#sdp() }
    const candidate = `candidate:${this.offers} for ${this.fingerprint}`
    setTimeout(() =>
      this.dispatchEvent(
        Object.assign(new Event("icecandidate"), {
          candidate: { toJSON: () => ({ candidate, sdpMid: "0", sdpMLineIndex: 0 }) }
        })
      )
    )
    if (this.signalingState === "stable") this.#negotiate()
  }
  async setRemoteDescription(description: Description) {
    this.#check()
    if (description.type === "offer") {
      // As browsers do, an offer in have-local-offer rolls the local one back
      if (this.signalingState !== "stable" && this.signalingState !== "have-local-offer")
        throw invalid(`An offer in ${this.signalingState}`)
      this.signalingState = "have-remote-offer"
    } else {
      if (this.signalingState !== "have-local-offer") throw invalid("An answer to nothing")
      this.signalingState = "stable"
      this.#settled = this.#offered
    }
    this.remoteDescription = description
    this.remotes.push(description)
    this.#receive(description.sdp)
    if (this.signalingState === "stable") this.#negotiate()
  }
  async addIceCandidate(candidate: RTCIceCandidateInit) {
    this.#check()
    if (!this.remoteDescription) throw invalid("A candidate before any description")
    this.candidates.push(candidate)
  }
  close() {
    this.signalingState = "closed"
    this.connectionState = "closed"
  }
  /** Its connection state changing, as when the network goes */
  become(state: RTCPeerConnectionState) {
    this.connectionState = state
    this.dispatchEvent(new Event("connectionstatechange"))
  }
  /** Whether DTLS would connect: each side's remote description names the other's certificate */
  dtls(other: FakePeerConnection) {
    return (
      !!this.remoteDescription?.sdp.split("\r\n").includes(other.fingerprint) &&
      !!other.remoteDescription?.sdp.split("\r\n").includes(this.fingerprint)
    )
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
