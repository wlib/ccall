// A page for looking at ccall's views without a camera, a server, or anyone else: the real call, stage and messages,
// with getUserMedia, the Permissions API and the devices shimmed to canvas and oscillator tracks, and the other
// people as fake links that carry canvas tracks. It's built apart from the app (vite.config.ts here), so none of it
// ships. What it shows comes from the address:
//
// - `view`: call (the default), left, refused (with `reason`), or incomplete
// - `n`: how many people, you included (1 to 8)
// - `shapes`: each other person's video, l (16:9) or p (9:16), repeated as needed; `self` is yours
// - `status`: each other person's connection, c (connected), w (connecting), r (reconnecting), or x (not verified)
// - `mic`, `camera`: off, or blocked (denied), or missing (no such device on this machine)
// - `prompt`: the browser's prompt is open, and never answered
// - `sound=blocked`: the browser won't play sound until a tap, as Chrome's autoplay policy may
// - `name`: yours, or none, a guest
// - `still`: no transitions, for a screenshot

import { mount } from "bruh/browser"
import { r } from "bruh/reactive"
import type { Peer } from "../../src/common/room.mts"
import { inputs as makeInputs } from "../../src/browser/inputs.mts"
import type { Link } from "../../src/browser/media.mts"
import type { PeerStatus } from "../../src/browser/peer.mts"
import { INCOMPLETE, type Phase, refusalOf, statusOf } from "../../src/browser/phase.mts"
import { recorder } from "../../src/browser/recording.mts"
import { Call } from "../../src/browser/ui/call.tsx"
import { Header, Message } from "../../src/browser/ui/chrome.tsx"

const params = new URL(location.href).searchParams
const view = params.get("view") ?? "call"
const count = Math.min(8, Math.max(1, Number(params.get("n") ?? 2)))
const shapes = params.get("shapes") ?? "llp"
const statuses = params.get("status") ?? "c"
const self = params.get("self") ?? (matchMedia("(orientation: portrait)").matches ? "p" : "l")

const NAMES = ["Ada", "Bo", "Cyd", "Dee", "Eli", "Fay", "Gus", "Hal"]
const STATUS: Record<string, PeerStatus> = {
  c: "connected",
  w: "connecting",
  r: "reconnecting",
  x: "not verified"
}

/** A video of someone: a soft gradient of their own hue, and a figure that breathes, drawn every frame */
const person = (hue: number, shape: string) => {
  const canvas = Object.assign(
    document.createElement("canvas"),
    shape === "p" ? { width: 360, height: 640 } : { width: 640, height: 360 }
  )
  const context = canvas.getContext("2d")!
  const draw = (time: number) => {
    const { width, height } = canvas
    const light = context.createLinearGradient(0, 0, width, height)
    light.addColorStop(0, `oklch(72% 0.09 ${hue})`)
    light.addColorStop(1, `oklch(42% 0.08 ${hue + 40})`)
    context.fillStyle = light
    context.fillRect(0, 0, width, height)
    const size = Math.min(width, height)
    const breath = Math.sin(time / 900 + hue) * size * 0.008
    context.fillStyle = `oklch(30% 0.04 ${hue + 180} / 0.55)`
    context.beginPath()
    context.ellipse(width / 2, height * 0.98, size * 0.36, size * 0.3 + breath, 0, Math.PI, 0)
    context.fill()
    context.beginPath()
    context.arc(width / 2, height * 0.52 - size * 0.12 + breath, size * 0.17, 0, 2 * Math.PI)
    context.fill()
  }
  // On a timer rather than each frame, so a page in the background still draws
  draw(0)
  setInterval(() => draw(performance.now()), 100)
  return canvas.captureStream(24).getVideoTracks()[0]
}

const tone = () => {
  const audio = new AudioContext()
  const destination = audio.createMediaStreamDestination()
  const oscillator = new OscillatorNode(audio, { frequency: 220 })
  const gain = new GainNode(audio, { gain: 0.05 })
  oscillator.connect(gain).connect(destination)
  oscillator.start()
  return destination.stream.getAudioTracks()[0]
}

// Still, for a screenshot, as a page in the background may hold a transition half way
if (params.has("still"))
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "*, ::before, ::after { transition: none !important; animation: none !important }"
    })
  )

//#region The browser's devices, shimmed

const blocked = new Set([
  params.get("mic") === "blocked" && "microphone",
  params.get("camera") === "blocked" && "camera"
])

const missing = new Set([params.get("mic") === "missing" && "audio", params.get("camera") === "missing" && "video"])
const isPrompting = params.has("prompt")

Object.defineProperty(navigator, "permissions", {
  value: {
    query: async ({ name }: { name: string }) =>
      Object.assign(new EventTarget(), { state: blocked.has(name) ? "denied" : isPrompting ? "prompt" : "granted" })
  }
})

Object.defineProperty(navigator, "mediaDevices", {
  value: Object.assign(new EventTarget(), {
    enumerateDevices: async () => [
      { deviceId: "front", kind: "videoinput", label: "FaceTime HD Camera", groupId: "a" },
      { deviceId: "mic", kind: "audioinput", label: "MacBook Pro Microphone", groupId: "a" },
      { deviceId: "speakers", kind: "audiooutput", label: "MacBook Pro Speakers", groupId: "a" }
    ],
    getUserMedia: async ({ video, audio }: MediaStreamConstraints) => {
      // The prompt left open
      if (isPrompting) return new Promise(() => {})
      if ((video && blocked.has("camera")) || (audio && blocked.has("microphone")))
        throw new DOMException("Permission denied", "NotAllowedError")
      if ((video && missing.has("video")) || (audio && missing.has("audio")))
        throw new DOMException("Requested device not found", "NotFoundError")
      return new MediaStream([...(video ? [person(250, self)] : []), ...(audio ? [tone()] : [])])
    }
  })
})

//#endregion

// The browser's autoplay policy, as Chrome may apply it: no sound until the page has been tapped
if (params.get("sound") === "blocked") {
  const play = HTMLMediaElement.prototype.play
  HTMLMediaElement.prototype.play = function () {
    return this.muted || navigator.userActivation.hasBeenActive
      ? play.call(this)
      : Promise.reject(new DOMException("play() can only be initiated by a user gesture", "NotAllowedError"))
  }
}

const inputs = makeInputs()
void inputs.start()
if (params.get("mic") === "off") inputs.microphone.toggle()
if (params.get("camera") === "off") inputs.camera.toggle()

const others = NAMES.slice(1, count).map((name, i) => ({ id: `p${i + 1}`, name, shape: shapes[i % shapes.length] }))
const peers = r<Record<string, Peer>>(Object.fromEntries(others.map(({ id, name }) => [id, { name }])))
const links = new Map<string, Link>(
  others.map(({ id, shape }, i) => [
    id,
    {
      tracks: r(STATUS[statuses[i % statuses.length]] === "connected" ? [person(30 + i * 47, shape)] : []),
      status: r(STATUS[statuses[i % statuses.length]] ?? "connected")
    }
  ])
)
const name = r<string | undefined>(params.has("name") ? params.get("name") || undefined : "Ada")
const recording = recorder(() =>
  [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(track => track !== undefined)
)

const phase = r<Phase>(
  view === "left"
    ? { kind: "left" }
    : view === "refused"
      ? { kind: "refused", reason: params.get("reason") ?? "The room is full" }
      : view === "incomplete"
        ? { kind: "incomplete" }
        : { kind: "in call", isMember: true }
)
const now = phase.peek()

mount(document.body, () => [
  <Header
    status={r(() => statusOf({ phase: phase.value, isConnected: true, isOnline: true, others: others.length }))}
  />,
  <main>
    {now.kind === "left" ? (
      <Message
        title="You left the call"
        action={{ label: "Rejoin", onclick: () => location.reload() }}
        recording={recording}
      />
    ) : now.kind === "refused" ? (
      <Message
        title={refusalOf(now.reason)}
        action={{ label: "Try again", onclick: () => {} }}
      />
    ) : now.kind === "incomplete" ? (
      <Message title={INCOMPLETE} />
    ) : (
      <Call
        inputs={inputs}
        others={r(() => others.map(({ id }) => id))}
        peers={peers}
        media={r({ link: (peer: string) => links.get(peer)! })}
        name={name}
        rename={given => (name.value = given)}
        rings={{
          isAvailable: r(true),
          isSubscribed: r(false),
          status: r(""),
          subscribe: async () => {},
          unsubscribe: async () => {},
          ring: async () => {}
        }}
        recording={recording}
        leave={() => {}}
      />
    )}
  </main>
])
