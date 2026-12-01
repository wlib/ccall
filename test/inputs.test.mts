// The inputs driving their machines over fake devices and a fake Permissions API: nothing that would prompt is asked
// for until the person asks, what's denied is never asked for, and what's granted later in the site's settings is
// asked for then

import { expect, test, vi } from "vitest"
import { Scope, runIn } from "bruh/reactive"
import { inputs as makeInputs } from "../src/browser/inputs.mts"
import { type FakeTrack, deferred, installMedia, settle } from "./browser-fakes.mts"

/** The fake devices, with a permission for each, which a test changes as the browser's settings would */
const setup = (states: Record<"camera" | "microphone", PermissionState>) => {
  const devices = installMedia()
  const statuses = Object.fromEntries(
    Object.entries(states).map(([name, state]) => [name, Object.assign(new EventTarget(), { state })])
  )
  Object.assign(navigator, { permissions: { query: async ({ name }: { name: string }) => statuses[name] } })
  const scope = new Scope(null)
  const inputs = runIn(scope, makeInputs)
  const change = (name: "camera" | "microphone", state: PermissionState) => {
    statuses[name].state = state
    statuses[name].dispatchEvent(new Event("change"))
  }
  return { devices, inputs, scope, change }
}

const kindsAsked = (asked: MediaStreamConstraints[]) =>
  asked.map(({ video, audio }) => [video && "video", audio && "audio"].filter(Boolean).join("+"))

test("on load only what's granted is asked for, so nothing prompts; asking, the person is prompted for the rest", async () => {
  const { devices, inputs, scope } = setup({ camera: "granted", microphone: "prompt" })
  await vi.waitFor(() => expect(inputs.camera.state.peek().kind).toBe("live"))
  await settle()
  expect(kindsAsked(devices.asked)).toEqual(["video"])
  expect(inputs.microphone.state.peek()).toMatchObject({ kind: "unasked", permission: "prompt" })
  await inputs.start()
  expect(kindsAsked(devices.asked)).toEqual(["video", "audio"])
  expect(inputs.microphone.state.peek().kind).toBe("live")
  scope.dispose()
})

test("what's denied is never asked for, and is blocked; allowed later in the site's settings, it's asked for then", async () => {
  const { devices, inputs, scope, change } = setup({ camera: "prompt", microphone: "denied" })
  await settle()
  await inputs.start()
  expect(kindsAsked(devices.asked)).toEqual(["video"])
  expect(inputs.microphone.state.peek()).toMatchObject({ kind: "failed", error: "NotAllowedError" })
  change("microphone", "granted")
  await vi.waitFor(() => expect(inputs.microphone.state.peek().kind).toBe("live"))
  expect(kindsAsked(devices.asked)).toEqual(["video", "audio"])
  scope.dispose()
})

test("off disables the track and keeps it, and stays off across a device switched", async () => {
  const { inputs, scope } = setup({ camera: "granted", microphone: "granted" })
  await vi.waitFor(() => expect(inputs.microphone.state.peek().kind).toBe("live"))
  const first = inputs.microphone.track.peek()!
  inputs.microphone.toggle()
  await settle()
  expect(first.enabled).toBe(false)
  inputs.microphone.chosen.value = "microphone-2"
  await vi.waitFor(() => expect(inputs.microphone.track.peek()).not.toBe(first))
  expect(inputs.microphone.track.peek()!.enabled).toBe(false)
  expect(inputs.microphone.state.peek()).toMatchObject({ kind: "live", isOn: false })
  scope.dispose()
})

test("without a camera, asking for both still gets the microphone, and only the camera fails", async () => {
  const { devices, inputs, scope } = setup({ camera: "prompt", microphone: "prompt" })
  const getUserMedia = devices.mediaDevices.getUserMedia
  devices.mediaDevices.getUserMedia = async constraints => {
    if (constraints.video) {
      devices.asked.push(constraints)
      throw new DOMException("No camera", "NotFoundError")
    }
    return getUserMedia(constraints)
  }
  await settle()
  await inputs.start()
  expect(kindsAsked(devices.asked)).toEqual(["video+audio", "video", "audio"])
  expect(inputs.camera.state.peek()).toMatchObject({ kind: "failed", error: "NotFoundError" })
  expect(inputs.microphone.state.peek().kind).toBe("live")
  scope.dispose()
})

test("what's off isn't asked for: turned off before it's asked, it never is, and turned on, only it is", async () => {
  const { devices, inputs, scope } = setup({ camera: "prompt", microphone: "prompt" })
  await settle()
  inputs.camera.toggle()
  await settle()
  expect(devices.asked).toEqual([])
  await inputs.start()
  expect(kindsAsked(devices.asked)).toEqual(["audio"])
  expect(inputs.camera.state.peek()).toMatchObject({ kind: "unasked", isOn: false })
  inputs.camera.toggle()
  await vi.waitFor(() => expect(inputs.camera.state.peek().kind).toBe("live"))
  expect(kindsAsked(devices.asked)).toEqual(["audio", "video"])
  scope.dispose()
})

test("a camera switched stops the old one first, and its ending then, as some phones' do, asks for nothing more", async () => {
  const { devices, inputs, scope } = setup({ camera: "granted", microphone: "denied" })
  await vi.waitFor(() => expect(inputs.camera.state.peek().kind).toBe("live"))
  const old = inputs.camera.track.peek() as unknown as FakeTrack
  const held = deferred()
  const getUserMedia = devices.mediaDevices.getUserMedia
  devices.mediaDevices.getUserMedia = async constraints => {
    await held.promise
    return getUserMedia(constraints)
  }
  inputs.camera.chosen.value = "camera-2"
  await settle()
  expect(old.readyState).toBe("ended")
  old.end()
  held.resolve()
  await vi.waitFor(() => expect(inputs.camera.state.peek().kind).toBe("live"))
  await settle()
  expect(devices.asked.map(({ video }) => (video as { deviceId?: { exact: string } }).deviceId?.exact)).toEqual([
    undefined,
    "camera-2"
  ])
  expect((inputs.camera.track.peek() as unknown as FakeTrack).deviceId).toBe("camera-2")
  scope.dispose()
})

/** getUserMedia as a browser with the camera blocked: any request with the camera fails whole, prompting for nothing */
const blockCamera = (devices: ReturnType<typeof setup>["devices"]) => {
  const getUserMedia = devices.mediaDevices.getUserMedia
  devices.mediaDevices.getUserMedia = async constraints => {
    if (constraints.video) {
      devices.asked.push(constraints)
      throw new DOMException("Permission denied", "NotAllowedError")
    }
    return getUserMedia(constraints)
  }
}

test.for([
  ["allowed", "granted"],
  ["not asked about yet", "prompt"]
] as const)(
  "the camera refused and the microphone %s, starting at once, as the page does at load, still gets the microphone",
  async ([, microphone]) => {
    const { devices, inputs, scope } = setup({ camera: "denied", microphone })
    blockCamera(devices)
    await inputs.start()
    await vi.waitFor(() => expect(inputs.microphone.state.peek().kind).toBe("live"))
    expect(kindsAsked(devices.asked)).toEqual(["audio"])
    expect(inputs.camera.state.peek()).toMatchObject({ kind: "failed", error: "NotAllowedError" })
    scope.dispose()
  }
)
