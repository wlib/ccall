// The page's three machines, which stay pure: where the person is in the call, each camera and microphone, and each
// other person's connection. Each is checked against what it must hold after any sequence of events, and the
// transitions that matter one by one, with the views derived from them

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import {
  type Device,
  type DeviceEvent,
  UNASKED,
  controlOf,
  howToAllow,
  isAskedWithoutPrompt,
  problemOf,
  recordWith,
  selfNote,
  stepDevice
} from "../src/browser/device.mts"
import { type PeerEvent, type PeerStatus, UNVERIFIED, peerNote, stepPeer } from "../src/browser/peer.mts"
import { type Phase, type PhaseEvent, isWanted, opened, refusalOf, statusOf, stepPhase } from "../src/browser/phase.mts"

//#region The phase

const phaseEvent: fc.Arbitrary<PhaseEvent> = fc.oneof(
  fc.boolean().map(isMember => ({ kind: "member" as const, isMember })),
  fc.constantFrom("The room is full", "Join first").map(reason => ({ kind: "refused" as const, reason })),
  fc.constant({ kind: "leave" as const }),
  fc.constant({ kind: "retry" as const })
)

const run = <S, E>(step: (state: S, event: E) => S, from: S, events: E[]) => {
  const states = [from]
  for (const event of events) states.push(step(states.at(-1)!, event))
  return states
}

test.prop([fc.array(phaseEvent, { maxLength: 40 })])("a link that isn't whole never joins", events => {
  for (const phase of run(stepPhase, opened(false), events)) expect(phase).toEqual({ kind: "incomplete" })
})

test.prop([fc.array(phaseEvent, { maxLength: 40 })])(
  "opening the link is joining, and it's in the room until a refusal, then again after Try again, until Leave, for good; in the call only once it was a member",
  events => {
    const phases = run(stepPhase, opened(true), events)
    expect(isWanted(phases[0])).toBe(true)
    let wanted = true
    let wasMember = false
    let hasLeft = false
    events.forEach((event, i) => {
      const after = phases[i + 1]
      if (!hasLeft && !wanted && event.kind === "retry") [wanted, wasMember] = [true, false]
      else if (wanted && event.kind === "member" && event.isMember) wasMember = true
      else if (wanted && event.kind === "refused") wanted = false
      else if (wanted && event.kind === "leave") [wanted, hasLeft] = [false, true]
      expect(isWanted(after)).toBe(wanted)
      expect(after.kind === "in call").toBe(wanted && wasMember)
      expect(after.kind === "left").toBe(hasLeft)
      expect(after.kind === "refused").toBe(!wanted && !hasLeft)
    })
  }
)

test("joining becomes the call once it's a member; losing the membership there is rejoining; a refusal says why calmly, and Try again joins again", () => {
  const joining = opened(true)
  expect(joining).toEqual({ kind: "joining" })
  expect(stepPhase(joining, { kind: "member", isMember: false })).toBe(joining)
  const inCall = stepPhase(joining, { kind: "member", isMember: true })
  expect(inCall).toEqual({ kind: "in call", isMember: true })
  const rejoining = stepPhase(inCall, { kind: "member", isMember: false })
  expect(rejoining).toEqual({ kind: "in call", isMember: false })
  const refused = stepPhase(rejoining, { kind: "refused", reason: "The room is full" })
  expect(refused).toEqual({ kind: "refused", reason: "The room is full" })
  expect(stepPhase(refused, { kind: "retry" })).toEqual({ kind: "joining" })
  expect(stepPhase(inCall, { kind: "retry" })).toBe(inCall)
  expect(refusalOf("The room is full")).toBe("This call is full right now. Try again when someone leaves.")
  expect(refusalOf("Too many joins just now, try again in a minute")).toBe(
    "Lots of people are joining right now. Try again in a minute."
  )
  expect(refusalOf("Join first")).toBe("Couldn't join this call. Try again in a moment.")
})

test("the header says where the call is, plainly, and nothing where there's no call", () => {
  const says = (phase: Phase, others = 0, isConnected = true, isOnline = true) =>
    statusOf({ phase, isConnected, isOnline, others })
  expect(says({ kind: "joining" })).toBe("Connecting…")
  expect(says({ kind: "in call", isMember: true }, 0, false)).toBe("Connecting…")
  expect(says({ kind: "in call", isMember: true }, 2, true, false)).toBe("No internet. Waiting to reconnect…")
  expect(says({ kind: "in call", isMember: true })).toBe("Just you so far")
  expect(says({ kind: "in call", isMember: true }, 1)).toBe("You and 1 other person")
  expect(says({ kind: "in call", isMember: true }, 3)).toBe("You and 3 other people")
  expect(says({ kind: "in call", isMember: false }, 3)).toBe("Connecting…")
  for (const phase of [{ kind: "left" }, { kind: "incomplete" }, { kind: "refused", reason: "x" }] as Phase[])
    expect(says(phase)).toBe("")
})

//#endregion

//#region Each input

const deviceEvent: fc.Arbitrary<DeviceEvent> = fc.oneof(
  fc
    .constantFrom("granted", "denied", "prompt", "unknown" as const)
    .map(permission => ({ kind: "permission" as const, permission })),
  fc.constant({ kind: "ask" as const }),
  fc.constant({ kind: "got" as const }),
  fc
    .constantFrom("NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError", "TypeError")
    .map(error => ({ kind: "failed" as const, error })),
  fc.constant({ kind: "toggle" as const })
)

test.prop([fc.array(deviceEvent, { maxLength: 40 })])(
  "it fails exactly when it says why; it's on as the toggles leave it, whatever else happens; its permission is the browser's last word; and asking for what's denied fails as blocked, never asking",
  events => {
    const devices = run(stepDevice, UNASKED, events)
    let isOn = true
    let permission = "unknown"
    events.forEach((event, i) => {
      const after = devices[i + 1]
      if (event.kind === "toggle") isOn = !isOn
      if (event.kind === "permission") permission = event.permission
      expect(after.isOn).toBe(isOn)
      expect(after.permission).toBe(permission)
      expect(after.kind === "failed").toBe(after.error !== undefined)
      if (permission === "denied") expect(problemOf(after)).toBe("blocked")
      if (event.kind === "ask" && permission === "denied")
        expect(after).toMatchObject({ kind: "failed", error: "NotAllowedError" })
      if (event.kind === "ask" && permission !== "denied") expect(after.kind).toBe("asking")
      if (event.kind === "got") expect(after.kind).toBe("live")
    })
  }
)

const device = (events: DeviceEvent[]) => events.reduce(stepDevice, UNASKED)

test("only what's granted and not asked for is asked for unprompted, and granted anew in the site's settings, what failed is asked for again", () => {
  expect(isAskedWithoutPrompt(UNASKED)).toBe(false)
  const granted = device([{ kind: "permission", permission: "granted" }])
  expect(isAskedWithoutPrompt(granted)).toBe(true)
  expect(isAskedWithoutPrompt(device([{ kind: "permission", permission: "prompt" }]))).toBe(false)
  // A camera granted but missing isn't asked for again and again
  const missing = stepDevice(stepDevice(granted, { kind: "ask" }), { kind: "failed", error: "NotFoundError" })
  expect(isAskedWithoutPrompt(missing)).toBe(false)
  expect(isAskedWithoutPrompt(stepDevice(missing, { kind: "permission", permission: "granted" }))).toBe(false)
  const blocked = device([{ kind: "permission", permission: "denied" }, { kind: "ask" }])
  expect(blocked).toMatchObject({ kind: "failed", error: "NotAllowedError" })
  const allowed = stepDevice(blocked, { kind: "permission", permission: "granted" })
  expect(allowed.kind).toBe("unasked")
  expect(isAskedWithoutPrompt(allowed)).toBe(true)
})

test("its control says what it is: on, off, or what's wrong", () => {
  const live = device([{ kind: "ask" }, { kind: "got" }])
  expect(controlOf(live, "microphone")).toEqual({ icon: "mic", label: "Mic", tone: "on" })
  expect(controlOf(stepDevice(live, { kind: "toggle" }), "microphone")).toEqual({
    icon: "mic-off",
    label: "Muted",
    tone: "off"
  })
  expect(controlOf(stepDevice(live, { kind: "toggle" }), "camera")).toMatchObject({ label: "Camera off" })
  const failed = (error: string) => device([{ kind: "ask" }, { kind: "failed", error }])
  expect(controlOf(failed("NotAllowedError"), "camera")).toEqual({
    icon: "camera-off",
    label: "Not allowed",
    tone: "problem"
  })
  expect(controlOf(failed("NotFoundError"), "camera").label).toBe("No camera")
  expect(controlOf(failed("NotReadableError"), "microphone").label).toBe("In use")
  expect(controlOf(failed("TypeError"), "microphone").label).toBe("Not working")
})

const IPHONE = "Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"
const CHROME = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/131.0 Safari/537.36"

/** Words a person might read that only someone technical would know ("Permissions" is Chrome's own menu's word) */
const JARGON = /fragment|key|verif|peer|error|device id|getUserMedia|NotAllowed/i

test("what the page says of the camera and microphone: that the browser is asking, what's off and how to turn it on in this browser, what's missing or in use, all in plain words", () => {
  const live: Device = { kind: "live", permission: "granted", isOn: true }
  const asking: Device = { kind: "asking", permission: "prompt", isOn: true }
  const blocked: Device = { kind: "failed", permission: "denied", isOn: true, error: "NotAllowedError" }
  const missing: Device = { kind: "failed", permission: "granted", isOn: true, error: "NotFoundError" }
  const busy: Device = { kind: "failed", permission: "granted", isOn: true, error: "NotReadableError" }
  const note = (camera: Device, microphone: Device, userAgent = CHROME) =>
    selfNote(
      [
        { name: "camera", device: camera },
        { name: "microphone", device: microphone }
      ],
      userAgent
    )
  expect(note(live, live)).toBeUndefined()
  // Granted already, asking prompts no one, so there's nothing to say
  expect(note({ ...asking, permission: "granted" }, live)).toBeUndefined()
  expect(note(asking, asking)).toEqual({ text: "Your browser is asking to use your camera and microphone. Tap Allow." })
  expect(note(blocked, blocked, IPHONE)).toEqual({
    text: "Your camera and microphone are turned off for this website, so others can't see or hear you. You can still see and hear everyone. To turn them on, tap aA in the address bar, tap Website Settings, and set Camera and Microphone to Allow, then tap Try again.",
    action: "reload"
  })
  expect(note(live, blocked)?.text).toMatch(
    /^Your microphone is turned off for this website, so others can't hear you\./
  )
  expect(note(busy, live)).toEqual({
    text: "Another app is using your camera. Close it, then tap Try again.",
    action: "retry"
  })
  expect(note(missing, missing)).toEqual({
    text: "There's no camera or microphone on this device, so others can't see or hear you. You can still see and hear everyone."
  })
  for (const [camera, microphone] of [
    [blocked, blocked],
    [asking, missing],
    [busy, blocked],
    [missing, live]
  ])
    expect(note(camera, microphone)?.text).not.toMatch(JARGON)
})

test.prop([
  fc.constantFrom(
    IPHONE,
    CHROME,
    "Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/133.0",
    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15"
  )
])("how to turn the camera and microphone on is steps for the browser it is, in plain words", userAgent => {
  expect(howToAllow(userAgent)).not.toMatch(JARGON)
  expect(howToAllow(userAgent)).toMatch(/^(tap|click|open)/)
})

test("what a recording is made with, said where it isn't everything", () => {
  const live: Device = { kind: "live", permission: "granted", isOn: true }
  const blocked: Device = { kind: "failed", permission: "denied", isOn: true, error: "NotAllowedError" }
  expect(
    recordWith([
      { name: "camera", device: live },
      { name: "microphone", device: live }
    ])
  ).toBe("Record")
  expect(
    recordWith([
      { name: "camera", device: { ...live, isOn: false } },
      { name: "microphone", device: blocked }
    ])
  ).toBe("Record with your camera and microphone off")
})

//#endregion

//#region Each connection

const peerEvent: fc.Arbitrary<PeerEvent> = fc.oneof(
  fc
    .constantFrom("new", "connecting", "connected", "disconnected", "failed", "closed" as const)
    .map(state => ({ kind: "state" as const, state })),
  fc.constant({ kind: "refused" as const }),
  fc.constant({ kind: "connect" as const })
)

test.prop([fc.array(peerEvent, { maxLength: 40 })])(
  "a refusal and a close last until a new connection; it's connected exactly when it last said so; and it's reconnecting only once this connection has been connected",
  events => {
    const statuses = run(stepPeer, "connecting" as PeerStatus, events)
    let end: PeerStatus | undefined
    let hasConnected = false
    events.forEach((event, i) => {
      const after = statuses[i + 1]
      if (event.kind === "connect") [end, hasConnected] = [undefined, false]
      else end ??= event.kind === "refused" ? "not verified" : event.state === "closed" ? "gone" : undefined
      if (end) return expect(after).toBe(end)
      if (event.kind === "state" && event.state === "connected") hasConnected = true
      expect(after === "connected").toBe(event.kind === "state" && event.state === "connected")
      if (after !== "connected") expect(after).toBe(hasConnected ? "reconnecting" : "connecting")
    })
  }
)

test("a tile says what's going on with a connection, and nothing once it's connected", () => {
  expect(peerNote("connecting")).toBe("Connecting…")
  expect(peerNote("reconnecting")).toBe("Reconnecting…")
  expect(peerNote("not verified")).toBe("Couldn't connect securely")
  for (const status of ["connecting", "reconnecting", "not verified"] as const)
    expect(peerNote(status)).not.toMatch(JARGON)
  expect(UNVERIFIED).not.toMatch(JARGON)
  for (const reason of ["The room is full", "Too many joins just now", "Join first", "Not connected to this room"])
    expect(refusalOf(reason)).not.toMatch(JARGON)
  expect(peerNote("connected")).toBeUndefined()
})

//#endregion
