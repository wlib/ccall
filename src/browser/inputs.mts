// The camera, the microphone and the speaker, as reactive values: permissions as the browser reports them, the
// devices there are, which one of each is chosen (remembered across visits), the tracks from the chosen ones, and
// whether each is on. Turning one off disables its track rather than stopping it, so what's published keeps
// flowing (silence, black) and the SFU never collects it as inactive. A track that ends, as when its device is
// unplugged, is replaced from the default device

import { r, watch, own, untrack, type Read, type Write } from "bruh/reactive"
import { frame, sampled } from "bruh/time"
import type { Kind } from "../common/room.mts"

export type Permission = PermissionState | "unknown"

/**
 * A permission's state as it changes. Where it can't be asked about (Firefox's camera and microphone), it's
 * unknown until a request for media says
 */
export const permission = (name: "camera" | "microphone"): Read<Permission> => {
  const state = r<Permission>("unknown")
  let status: PermissionStatus | undefined
  let isStopped = false
  const changed = () => {
    state.value = status!.state
  }
  navigator.permissions?.query({ name: name as PermissionName }).then(
    found => {
      if (isStopped) return
      status = found
      state.value = found.state
      found.addEventListener("change", changed)
    },
    () => {}
  )
  own(() => {
    isStopped = true
    status?.removeEventListener("change", changed)
  })
  return state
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
  a.every(
    (device, i) =>
      device.deviceId === b[i].deviceId && device.label === b[i].label && device.kind === b[i].kind
  )

/** The media devices there are, as they come and go, and once permission shows their labels */
export const devices = (refresh: Read<unknown>[]) => {
  const list = r<MediaDeviceInfo[]>([], { isEqual: isSameDevices })
  const enumerate = async () => {
    try {
      list.value = (await navigator.mediaDevices.enumerateDevices()).filter(
        ({ deviceId }) => deviceId
      )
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
  permission: Read<Permission>
  /** The chosen device, or the default */
  chosen: Write<string | undefined>
  /** Whether it's on: off disables the track */
  on: Write<boolean>
  track: Read<MediaStreamTrack | undefined>
  /** Why there's no track, if asking for one failed */
  error: Read<DOMException | Error | undefined>
}

/**
 * The inputs. Nothing is asked for until `start()`, which asks for both at once (one prompt), and then each again
 * as its chosen device changes. Everything stops with the current scope
 */
export const inputs = () => {
  const permissions = { video: permission("camera"), audio: permission("microphone") }
  const tracks = { video: r<MediaStreamTrack>(), audio: r<MediaStreamTrack>() }
  const errors = { video: r<DOMException | Error>(), audio: r<DOMException | Error>() }
  const chosen = { video: remembered("ccall-camera"), audio: remembered("ccall-microphone") }
  const on = { video: r(true), audio: r(true) }
  const speaker = remembered("ccall-speaker")
  const isStarted = r(false)
  const all = devices([permissions.video, permissions.audio, tracks.video, tracks.audio])
  // Requests per kind, so a slower earlier one never replaces a later one's track
  const asked = { video: 0, audio: 0 }
  let isStopped = false

  const take = (kind: Kind, track: MediaStreamTrack) => {
    const previous = tracks[kind].peek()
    track.enabled = on[kind].peek()
    track.addEventListener(
      "ended",
      () => {
        if (tracks[kind].peek() !== track || isStopped) return
        tracks[kind].value = undefined
        void ask([kind], true)
      },
      { once: true }
    )
    tracks[kind].value = track
    errors[kind].value = undefined
    // What was chosen is what this device is, so a default gets its id
    const { deviceId } = track.getSettings()
    if (deviceId && chosen[kind].peek() !== deviceId && chosen[kind].peek() !== undefined)
      chosen[kind].value = deviceId
    previous?.stop()
  }

  /** Asks for tracks of the kinds given from their chosen devices, or the defaults */
  const ask = async (kinds: Kind[], isDefault = false) => {
    const wanted = kinds.filter(kind => permissions[kind].peek() !== "denied")
    if (!wanted.length) return
    const tickets = Object.fromEntries(wanted.map(kind => [kind, ++asked[kind]])) as Partial<
      Record<Kind, number>
    >
    const constraints = (kind: Kind) =>
      wanted.includes(kind) && constraintsOf(kind, isDefault ? undefined : chosen[kind].peek())
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: constraints("video"),
        audio: constraints("audio")
      })
    } catch (error) {
      // A chosen device that's gone is tried once more as the default
      if ((error as DOMException).name === "OverconstrainedError" && !isDefault)
        return ask(kinds, true)
      for (const kind of wanted)
        if (tickets[kind] === asked[kind]) errors[kind].value = error as DOMException
      return
    }
    for (const track of stream.getTracks()) {
      const kind = track.kind as Kind
      if (isStopped || tickets[kind] !== asked[kind]) track.stop()
      else take(kind, track)
    }
  }

  // A device chosen anew, once started, is asked for
  for (const kind of ["video", "audio"] as const)
    watch(
      [chosen[kind]],
      () => {
        const id = chosen[kind].peek()
        if (isStarted.peek() && id !== tracks[kind].peek()?.getSettings().deviceId) void ask([kind])
      },
      { skipFirst: true }
    )

  // Off disables the track, whichever it is
  watch(() => {
    for (const kind of ["video", "audio"] as const) {
      const track = tracks[kind].value
      if (track) track.enabled = on[kind].value
    }
  })

  own(() => {
    isStopped = true
    tracks.video.peek()?.stop()
    tracks.audio.peek()?.stop()
  })

  const inputOf = (kind: Kind): Input => ({
    kind,
    permission: permissions[kind],
    chosen: chosen[kind],
    on: on[kind],
    track: tracks[kind],
    error: errors[kind]
  })

  return {
    camera: inputOf("video"),
    microphone: inputOf("audio"),
    cameras: r(() => all.value.filter(({ kind }) => kind === "videoinput")),
    microphones: r(() => all.value.filter(({ kind }) => kind === "audioinput")),
    /** Speakers, where the browser lets a page choose one */
    speakers: r(() =>
      "setSinkId" in HTMLMediaElement.prototype
        ? all.value.filter(({ kind }) => kind === "audiooutput")
        : []
    ),
    speaker,
    isStarted: isStarted as Read<boolean>,
    /** Asks for the camera and microphone, which prompts where they aren't granted yet */
    start: async () => {
      if (untrack(() => isStarted.value)) return
      isStarted.value = true
      await ask(["video", "audio"])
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
