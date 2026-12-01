// A camera or microphone, as a pure transition of what happens to it: not asked for yet, being asked for, live, or
// failed and why, with what the browser's permission says and whether the person has it on. Asking for one whose
// permission is denied fails at once, as the browser would, without asking. What the page says of the inputs (that
// the browser is asking, what's off and how to turn it on, what's missing or in use, what a recording is made with)
// is derived from these alone

export type Permission = PermissionState | "unknown"

export type Device = {
  kind: "unasked" | "asking" | "live" | "failed"
  permission: Permission
  /** Whether the person wants it on, which holds across switching devices */
  isOn: boolean
  /** Why it failed: a DOMException's name */
  error?: string
}

export type DeviceEvent =
  /** The browser's permission changed */
  | { kind: "permission"; permission: Permission }
  /** It's being asked for: by the person, being granted already, a device chosen, or its track ending */
  | { kind: "ask" }
  | { kind: "got" }
  | { kind: "failed"; error: string }
  | { kind: "toggle" }

export const UNASKED: Device = { kind: "unasked", permission: "unknown", isOn: true }

export const stepDevice = (device: Device, event: DeviceEvent): Device => {
  const { permission, isOn } = device
  switch (event.kind) {
    case "permission":
      // Granted anew, as in the site's settings, what failed is to be asked for again
      return event.permission === "granted" && permission !== "granted" && device.kind === "failed"
        ? { kind: "unasked", permission: "granted", isOn }
        : { ...device, permission: event.permission }
    case "ask":
      return permission === "denied"
        ? { kind: "failed", permission, isOn, error: "NotAllowedError" }
        : { kind: "asking", permission, isOn }
    case "got":
      return { kind: "live", permission, isOn }
    case "failed":
      return { kind: "failed", permission, isOn, error: event.error }
    case "toggle":
      return { ...device, isOn: !isOn }
  }
}

/** Whether it's asked for without anyone asking, which never prompts: granted, on, and not asked for yet */
export const isAskedWithoutPrompt = (device: Device) =>
  device.permission === "granted" && device.kind === "unasked" && device.isOn

/** Whether it's sending: live and on */
export const isSending = (device: Device) => device.kind === "live" && device.isOn

/** What's wrong with it, if anything, as one word for its control */
export const problemOf = (device: Device) => {
  if (device.permission === "denied") return "blocked"
  if (device.kind !== "failed") return undefined
  switch (device.error) {
    case "NotAllowedError":
    case "SecurityError":
      return "blocked"
    case "NotFoundError":
    case "OverconstrainedError":
      return "missing"
    case "NotReadableError":
    case "AbortError":
      return "busy"
    default:
      return "failed"
  }
}

export type Named = { name: "camera" | "microphone"; device: Device }

const list = (names: string[]) => new Intl.ListFormat("en").format(names)

/** How to allow the camera and microphone in the browser this is, as steps anyone can follow */
export const howToAllow = (userAgent: string, what = "Camera and Microphone") =>
  /iPhone|iPad/.test(userAgent)
    ? `tap aA in the address bar, tap Website Settings, and set ${what} to Allow`
    : /Firefox\//.test(userAgent)
      ? "click the crossed-out camera next to the web address, and clear the blocks"
      : /Safari\//.test(userAgent) && !/Chrome\/|Chromium\/|Edg\//.test(userAgent)
        ? `open the Safari menu, choose Settings for this website, and set ${what} to Allow`
        : /Android/.test(userAgent)
          ? `tap the icon next to the web address, tap Permissions, and turn on ${what}`
          : `click the icon next to the web address, and turn on ${what}`

/**
 * What the page says of this device's camera and microphone, if anything: that the browser is asking, or what's
 * wrong, in plain words, with what to do about it. The call works either way: anyone without a camera or microphone
 * still sees and hears everyone
 */
export const selfNote = (
  inputs: Named[],
  userAgent: string
): { text: string; action?: "reload" | "retry" } | undefined => {
  const having = (problem: string) =>
    inputs.filter(({ device }) => problemOf(device) === problem).map(({ name }) => name)
  const [blocked, missing, busy, failed] = ["blocked", "missing", "busy", "failed"].map(having)
  const is = (names: string[]) => (names.length > 1 ? "are" : "is")
  /** What others can't do for want of these */
  const sense = (names: string[]) => (names.length > 1 ? "see or hear" : names[0] === "camera" ? "see" : "hear")
  if (blocked.length)
    return {
      text: `Your ${list(blocked)} ${is(blocked)} turned off for this website, so others can't ${sense(blocked)} you. You can still see and hear everyone. To turn ${blocked.length > 1 ? "them" : "it"} on, ${howToAllow(userAgent, list(blocked.map(name => name[0].toUpperCase() + name.slice(1))))}, then tap Try again.`,
      action: "reload"
    }
  if (busy.length)
    return {
      text: `Another app is using your ${list(busy)}. Close it, then tap Try again.`,
      action: "retry"
    }
  if (failed.length) return { text: `Your ${list(failed)} didn't start. Tap Try again.`, action: "retry" }
  if (missing.length)
    return {
      text: `There's no ${list(missing).replace(" and ", " or ")} on this device, so others can't ${sense(missing)} you. You can still see and hear everyone.`
    }
  const asking = inputs.filter(({ device }) => device.kind === "asking" && device.permission !== "granted")
  return asking.length
    ? { text: `Your browser is asking to use your ${list(asking.map(({ name }) => name))}. Tap Allow.` }
    : undefined
}

/** What a recording is made with, said where it isn't everything: "Record with your camera off" */
export const recordWith = (inputs: Named[]) => {
  const off = inputs.filter(({ device }) => !isSending(device)).map(({ name }) => name)
  return off.length ? `Record with your ${list(off)} off` : "Record"
}

/** How its control shows it: an icon, a word, and a tone, on, off, or a problem */
export const controlOf = (device: Device, what: "camera" | "microphone") => {
  const problem = problemOf(device)
  const isCamera = what === "camera"
  const isOn = device.isOn && !problem
  return {
    icon: isCamera ? (isOn ? "camera" : "camera-off") : isOn ? "mic" : "mic-off",
    label:
      problem === "blocked"
        ? "Not allowed"
        : problem === "missing"
          ? isCamera
            ? "No camera"
            : "No mic"
          : problem === "busy"
            ? "In use"
            : problem
              ? "Not working"
              : isOn
                ? isCamera
                  ? "Camera"
                  : "Mic"
                : isCamera
                  ? "Camera off"
                  : "Muted",
    tone: problem ? ("problem" as const) : isOn ? ("on" as const) : ("off" as const)
  }
}
