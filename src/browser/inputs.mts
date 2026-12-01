// The camera, the microphone and the speaker, as reactive values: permissions as the browser reports them, the
// devices there are, which one of each is chosen (remembered across visits), the tracks from the chosen ones, and
// each one's machine (device.mts). Turning one off disables its track rather than stopping it, so what's sent keeps
// flowing (silence, black) and nothing renegotiates. A track that ends, as when its device is unplugged or the system
// takes it back, is replaced from the default device

import { r, watch, own, type Read, type Write } from "bruh/reactive"
import { frame, sampled } from "bruh/time"
import type { Kind } from "../common/room.mts"
import { type Device, type DeviceEvent, type Permission, UNASKED, isAskedWithoutPrompt, stepDevice } from "./device.mts"

/**
 * A permission's state as it changes, and once the browser has first said it. Where it can't be asked about (older
 * Firefox's camera and microphone), it's unknown until a request for media says
 */
export const permission = (
  name: "camera" | "microphone"
): { state: Read<Permission>; known: Promise<void> } => {
  const state = r<Permission>("unknown")
  let status: PermissionStatus | undefined
  let isStopped = false
  const changed = () => {
    state.value = status!.state
  }
  const known = Promise.resolve(
    navigator.permissions?.query({ name: name as PermissionName }).then(
      found => {
        if (isStopped) return
        status = found
        state.value = found.state
        found.addEventListener("change", changed)
      },
      () => {}
    )
  )
  own(() => {
    isStopped = true
    status?.removeEventListener("change", changed)
  })
  return { state, known }
}

/** A string kept in localStorage under a key, where storage works */
export const remembered = (key: string): Write<string | undefined> => {
  const read = () => {
    try {
      return localStorage.getItem(key) ?? undefined
    } catch {
      return undefined
    }
  }
  const value = r(read())
  watch(
    [value],
    () => {
      try {
        const kept = value.peek()
        if (kept === undefined) localStorage.removeItem(key)
        else localStorage.setItem(key, kept)
      } catch {}
    },
    { skipFirst: true }
  )
  return value
}

const isSameDevices = (a: MediaDeviceInfo[], b: MediaDeviceInfo[]) =>
  a.length === b.length &&
  a.every((device, i) => device.deviceId === b[i].deviceId && device.label === b[i].label && device.kind === b[i].kind)

/** The media devices there are, as they come and go, and once permission shows their labels */
export const devices = (refresh: Read<unknown>[]) => {
  const list = r<MediaDeviceInfo[]>([], { isEqual: isSameDevices })
  const enumerate = async () => {
    try {
      list.value = (await navigator.mediaDevices.enumerateDevices()).filter(({ deviceId }) => deviceId)
    } catch {
      list.value = []
    }
  }
  navigator.mediaDevices?.addEventListener("devicechange", enumerate)
  own(() => navigator.mediaDevices?.removeEventListener("devicechange", enumerate))
  watch(refresh, () => void enumerate())
  return list
}

const constraintsOf = (kind: Kind, deviceId: string | undefined): MediaTrackConstraints =>
  kind === "video"
    ? {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: "user",
        ...(deviceId && { deviceId: { exact: deviceId } })
      }
    : {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(deviceId && { deviceId: { exact: deviceId } })
      }

export type Input = {
  kind: Kind
  /** Where it is: asked for or not, live, or failed, with its permission and whether it's on */
  state: Read<Device>
  /** The chosen device, or the default */
  chosen: Write<string | undefined>
  track: Read<MediaStreamTrack | undefined>
  /** On or off: off disables the track, and on asks for one not asked for yet */
  toggle: () => void
  /** Asks for it again, as after it failed */
  ask: () => Promise<void>
}

const KINDS = ["video", "audio"] as const

/**
 * The inputs, each a device machine (device.mts) this drives. Nothing that would prompt is asked for until `start()`,
 * which the page calls as it opens, asking for those that are on at once (one prompt), or one is turned on; what's
 * granted already is asked for on its own, as is what's granted later, a device chosen anew, and a device whose track
 * ended, from the default. One that's off is never asked for. Everything stops with the current scope
 */
export const inputs = () => {
  const asking = { video: permission("camera"), audio: permission("microphone") }
  const permissions = { video: asking.video.state, audio: asking.audio.state }
  // Asked for only once the browser has said what's allowed, so what's denied is never asked for with what isn't: one
  // request with a denied camera fails whole, with no prompt for the microphone. A browser that never says isn't
  // waited on for long
  const known = Promise.race([
    Promise.all([asking.video.known, asking.audio.known]),
    new Promise(resolve => setTimeout(resolve, 1_000))
  ])
  const states = { video: r(UNASKED), audio: r(UNASKED) }
  const tracks = { video: r<MediaStreamTrack>(), audio: r<MediaStreamTrack>() }
  const chosen = { video: remembered("ccall-camera"), audio: remembered("ccall-microphone") }
  const speaker = remembered("ccall-speaker")
  const all = devices([permissions.video, permissions.audio, tracks.video, tracks.audio])
  // Requests per kind, so a slower earlier one never replaces a later one's track
  const asked = { video: 0, audio: 0 }
  let isStopped = false

  const send = (kind: Kind, event: DeviceEvent) => {
    states[kind].value = stepDevice(states[kind].peek(), event)
  }

  const take = (kind: Kind, track: MediaStreamTrack) => {
    const previous = tracks[kind].peek()
    track.enabled = states[kind].peek().isOn
    track.addEventListener(
      "ended",
      () => {
        // One replaced already, or ended by its replacement opening, as some phones' cameras do, needs nothing
        if (tracks[kind].peek() !== track || isStopped || states[kind].peek().kind === "asking") return
        tracks[kind].value = undefined
        // Taken by another tab or app while this page is hidden, it's asked for once this page is seen again, so two
        // pages don't take a camera back and forth for good
        if (globalThis.document?.visibilityState !== "hidden") return void ask([kind], true)
        document.addEventListener("visibilitychange", () => !isStopped && void ask([kind], true), { once: true })
      },
      { once: true }
    )
    tracks[kind].value = track
    send(kind, { kind: "got" })
    // What was chosen is what this device is, so a default gets its id
    const { deviceId } = track.getSettings()
    if (deviceId && chosen[kind].peek() !== deviceId && chosen[kind].peek() !== undefined) chosen[kind].value = deviceId
    previous?.stop()
  }

  /** Asks for tracks of the kinds given from their chosen devices, or the defaults, but those the browser denies */
  const ask = async (kinds: Kind[], isDefault = false) => {
    for (const kind of kinds) send(kind, { kind: "ask" })
    const wanted = kinds.filter(kind => states[kind].peek().kind === "asking")
    if (!wanted.length) return
    const tickets = Object.fromEntries(wanted.map(kind => [kind, ++asked[kind]])) as Partial<Record<Kind, number>>
    const constraints = (kind: Kind) =>
      wanted.includes(kind) && constraintsOf(kind, isDefault ? undefined : chosen[kind].peek())
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: constraints("video"),
        audio: constraints("audio")
      })
    } catch (error) {
      const { name } = error as DOMException
      // A chosen device that's gone is tried once more as the default
      if (name === "OverconstrainedError" && !isDefault) return ask(wanted, true)
      // Both at once fail together, as for want of a camera, so each is tried alone, and only what fails fails. Refused,
      // only what's granted already is tried alone, as the camera denied and the microphone allowed, so no prompt shows
      // twice
      const again =
        wanted.length < 2
          ? []
          : name === "NotAllowedError"
            ? wanted.filter(kind => permissions[kind].peek() === "granted")
            : wanted
      for (const kind of wanted)
        if (!again.includes(kind) && tickets[kind] === asked[kind] && !isStopped)
          send(kind, { kind: "failed", error: name ?? "Error" })
      return void (await Promise.all(again.map(kind => ask([kind], isDefault))))
    }
    for (const track of stream.getTracks()) {
      const kind = track.kind as Kind
      if (isStopped || tickets[kind] !== asked[kind]) track.stop()
      else take(kind, track)
    }
  }

  for (const kind of KINDS) {
    watch([permissions[kind]], () => send(kind, { kind: "permission", permission: permissions[kind].peek() }))
    // A device chosen anew, once asked for, is asked for
    watch(
      [chosen[kind]],
      () => {
        const id = chosen[kind].peek()
        const current = tracks[kind].peek()
        if (states[kind].peek().kind === "unasked" || id === current?.getSettings().deviceId) return
        // Many phones won't open a second camera while one is open
        if (kind === "video") current?.stop()
        void ask([kind])
      },
      { skipFirst: true }
    )
  }

  // What's granted, and not asked for yet, is asked for, which prompts for nothing
  watch([states.video, states.audio], () => {
    const kinds = KINDS.filter(kind => isAskedWithoutPrompt(states[kind].peek()))
    if (kinds.length) void ask(kinds)
  })

  // Off disables the track, whichever it is
  watch(() => {
    for (const kind of KINDS) {
      const track = tracks[kind].value
      if (track) track.enabled = states[kind].value.isOn
    }
  })

  own(() => {
    isStopped = true
    tracks.video.peek()?.stop()
    tracks.audio.peek()?.stop()
  })

  const inputOf = (kind: Kind): Input => ({
    kind,
    state: states[kind],
    chosen: chosen[kind],
    track: tracks[kind],
    toggle: () => {
      send(kind, { kind: "toggle" })
      const { kind: where, isOn } = states[kind].peek()
      if (isOn && where === "unasked") void ask([kind])
    },
    ask: () => ask([kind])
  })

  return {
    camera: inputOf("video"),
    microphone: inputOf("audio"),
    cameras: r(() => all.value.filter(({ kind }) => kind === "videoinput")),
    microphones: r(() => all.value.filter(({ kind }) => kind === "audioinput")),
    /** Speakers, where the browser lets a page choose one */
    speakers: r(() =>
      "setSinkId" in HTMLMediaElement.prototype ? all.value.filter(({ kind }) => kind === "audiooutput") : []
    ),
    speaker,
    /**
     * Asks for the camera and microphone that are on and aren't live, once the browser has said what's allowed, which
     * prompts for those not granted yet
     */
    start: async () => {
      await known
      if (isStopped) return
      return ask(
        KINDS.filter(kind => {
          const { kind: where, isOn } = states[kind].peek()
          return isOn && where !== "live" && where !== "asking"
        })
      )
    }
  }
}

export type Inputs = ReturnType<typeof inputs>

//#region The peak meter

let context: AudioContext | undefined

/** The page's one AudioContext, resumed, as it can be from a click */
export const audioContext = () => {
  context ??= new AudioContext()
  if (context.state === "suspended") void context.resume().catch(() => {})
  return context
}

/**
 * A track's peak volume from 0 to 1, sampled every frame while the current scope lasts: the loudest of an
 * analyser's frequency bins
 */
export const peakOf = (track: Read<MediaStreamTrack | undefined>): Read<number> => {
  let analyser: AnalyserNode | undefined
  let bins = new Uint8Array(0)
  watch(() => {
    const current = track.value
    if (!current) return
    try {
      const audio = audioContext()
      const source = new MediaStreamAudioSourceNode(audio, {
        mediaStream: new MediaStream([current])
      })
      // The smallest the analyser takes
      const made = (analyser = new AnalyserNode(audio, {
        fftSize: 2 ** 5,
        smoothingTimeConstant: 0.7
      }))
      source.connect(made)
      bins = new Uint8Array(made.frequencyBinCount)
      return () => {
        source.disconnect()
        if (analyser === made) analyser = undefined
      }
    } catch {}
  })
  return sampled(
    () => {
      if (!analyser) return 0
      analyser.getByteFrequencyData(bins)
      return Math.max(0, ...bins) / 255
    },
    frame(),
    { isEqual: (a, b) => Math.abs(a - b) < 0.01 }
  )
}

//#endregion
