// The camera and microphone as the person sees them: a preview with a level meter, the controls to turn each on and
// off, a note of what's going on with them in plain words, and which devices to use. All of it is derived from each
// input's machine (device.mts)

import { r, watch, type Read, type Write } from "bruh/reactive"
import { MemoMap } from "bruh/components/misc"
import { controlOf, selfNote, type Named } from "../device.mts"
import { type Input, type Inputs, peakOf } from "../inputs.mts"
import { Control, Icon } from "./chrome.tsx"
import { Video, streamOf } from "./video.tsx"

const named = (inputs: Inputs): Read<Named[]> =>
  r(() => [
    { name: "camera", device: inputs.camera.state.value },
    { name: "microphone", device: inputs.microphone.state.value }
  ])

/**
 * On and off for one input, showing which it is, or what's wrong. One that's wrong draws the eye to the note that
 * says what to do, as only that (the browser's settings, another app) can change it
 */
export const Toggle = ({ input }: { input: Input }) => {
  const what = input.kind === "video" ? "Camera" : "Microphone"
  const control = r(() => controlOf(input.state.value, input.kind === "video" ? "camera" : "microphone"))
  return (
    <Control
      icon={r(() => control.value.icon)}
      label={r(() => control.value.label)}
      tone={r(() => control.value.tone)}
      name={r(() => (control.value.tone === "problem" ? `${what}: ${control.value.label}` : what))}
      pressed={r(() => (control.value.tone === "problem" ? undefined : input.state.value.isOn))}
      onclick={() => {
        if (control.peek().tone !== "problem") return input.toggle()
        document
          .getElementById(NOTE)
          ?.animate({ scale: [1, 1.04, 1] }, { duration: 400, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" })
      }}
    />
  )
}

/** This device's camera, mirrored, with the microphone's level, and each one's toggle over it */
export const Preview = ({ inputs }: { inputs: Inputs }) => {
  // Sampled every frame for as long as the preview is shown
  const peak = peakOf(inputs.microphone.track)
  const stream = streamOf(() => [inputs.camera.track.value])
  const isShown = r(() => !!stream.value && inputs.camera.state.value.isOn)
  return (
    <div class="preview">
      <Video
        stream={stream}
        muted
        mirrored
        hidden={r(() => !isShown.value)}
      />
      {() => (isShown.value ? null : <Icon name="person" />)}
      <div
        class="level"
        aria-hidden="true"
        style={{ "--level": r(() => String(inputs.microphone.state.value.isOn ? peak.value : 0)) }}
      />
      <div class="toggles">
        <Toggle input={inputs.microphone} />
        <Toggle input={inputs.camera} />
      </div>
    </div>
  )
}

/** Where the note about this device's camera and microphone is, to draw the eye to it */
const NOTE = "self-note"

/**
 * What's going on with this device's camera and microphone, if anything, in plain words: that the browser is asking,
 * or what's off and how to turn it on, with Try again where that helps. Nothing in it needs understanding: the call
 * works whatever it says
 */
export const SelfNote = ({ inputs }: { inputs: Inputs }) => {
  const all = named(inputs)
  // Rendered anew only when what it says changes
  const note = r(() => selfNote(all.value, navigator.userAgent), { isEqual: (a, b) => a?.text === b?.text })
  return () => {
    const now = note.value
    if (!now) return null
    return (
      <div
        class={{ note: true, self: true, asking: !now.action }}
        id={NOTE}
        role="status"
      >
        <p>{now.text}</p>
        {now.action ? (
          <button
            type="button"
            class="button"
            // Allowed in the site's settings, a reload asks again: some browsers never say it changed
            onclick={() => (now.action === "reload" ? location.reload() : void inputs.start())}
          >
            Try again
          </button>
        ) : null}
      </div>
    )
  }
}

const DeviceSelect = ({
  label,
  devices,
  chosen
}: {
  label: string
  devices: Read<MediaDeviceInfo[]>
  chosen: Write<string | undefined>
}) => {
  // Each device's option is made once, and its label read anew, as a device's label shows once permission is granted
  const labelOf = (id: string) => devices.value.find(device => device.deviceId === id)?.label
  return (
    <label class="field">
      <span>{label}</span>
      <select
        onchange={event => (chosen.value = event.currentTarget.value || undefined)}
        bruh={{
          // Which option is selected is a property once someone has chosen
          ref: select =>
            watch(() => {
              void devices.value
              select.value = chosen.value ?? ""
            })
        }}
      >
        <option value="">Default</option>
        <MemoMap
          items={devices}
          getKey={device => device.deviceId}
        >
          {({ deviceId }: MediaDeviceInfo) => (
            <option value={deviceId}>{() => labelOf(deviceId) || `Unnamed ${label.toLowerCase()}`}</option>
          )}
        </MemoMap>
      </select>
    </label>
  )
}

/** Which camera, microphone and speaker to use, where there's a choice */
export const DeviceChoices = ({ inputs }: { inputs: Inputs }) => {
  const hasSpeakers = r(() => inputs.speakers.value.length > 0)
  return (
    <div class="choices">
      <DeviceSelect
        label="Camera"
        devices={inputs.cameras}
        chosen={inputs.camera.chosen}
      />
      <DeviceSelect
        label="Microphone"
        devices={inputs.microphones}
        chosen={inputs.microphone.chosen}
      />
      {() =>
        hasSpeakers.value ? (
          <DeviceSelect
            label="Speaker"
            devices={inputs.speakers}
            chosen={inputs.speaker}
          />
        ) : null
      }
    </div>
  )
}
