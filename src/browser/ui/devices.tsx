// Choosing the camera, microphone and speaker, with a preview, a peak meter, the switches to turn each off, and what
// the browser's permissions allow

import { r, watch, type Read, type Write } from "bruh/reactive"
import { MemoMap } from "bruh/components/misc"
import { type Input, type Inputs, peakOf } from "../inputs.mts"
import { Video, streamOf } from "./video.tsx"

const nameOf = (input: Input) => (input.kind === "video" ? "camera" : "microphone")

const list = (items: string[]) => new Intl.ListFormat("en").format(items)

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
    <label class="device">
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

/** On and off for the camera and the microphone */
export const Switches = ({ inputs }: { inputs: Inputs }) => (
  <div class="switches">
    {[inputs.camera, inputs.microphone].map(input => (
      <button
        type="button"
        class={{ switch: true, off: r(() => !input.on.value) }}
        disabled={r(() => !input.track.value)}
        onclick={() => (input.on.value = !input.on.value)}
      >
        {() => `${input.on.value ? "Turn off" : "Turn on"} ${nameOf(input)}`}
      </button>
    ))}
  </div>
)

/** What the browser allows, and asking for what it hasn't been asked for */
export const Permissions =
  ({ inputs }: { inputs: Inputs }) =>
  () => {
    const all = [inputs.camera, inputs.microphone]
    const denied = all.filter(
      input => input.permission.value === "denied" || input.error.value?.name === "NotAllowedError"
    )
    if (denied.length)
      return (
        <p class="note">
          Your browser is blocking your {list(denied.map(nameOf))}. Allow{" "}
          {denied.length > 1 ? "them" : "it"} in this site's settings, then reload.
        </p>
      )
    if (!inputs.isStarted.value)
      return (
        <p class="note">
          ccall will ask to use your{" "}
          {list(all.filter(input => input.permission.value !== "granted").map(nameOf))}.{" "}
          <button
            type="button"
            onclick={() => void inputs.start()}
          >
            Allow
          </button>
        </p>
      )
    const failed = all.filter(input => input.error.value)
    if (failed.length)
      return (
        <p class="note">
          Couldn't use your {list(failed.map(nameOf))}: {failed[0].error.value!.message}
        </p>
      )
    return null
  }

export const Devices = ({ inputs }: { inputs: Inputs }) => {
  // Sampled every frame for as long as the panel is shown
  const peak = peakOf(inputs.microphone.track)
  const preview = streamOf(() => [inputs.camera.track.value])
  return (
    <section class="devices">
      <div class="preview">
        <Video
          stream={preview}
          muted
          mirrored
        />
      </div>
      <Switches inputs={inputs} />
      <Permissions inputs={inputs} />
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
      <meter
        min={0}
        max={1}
        value={peak}
      />
      {() =>
        inputs.speakers.value.length ? (
          <DeviceSelect
            label="Speaker"
            devices={inputs.speakers}
            chosen={inputs.speaker}
          />
        ) : null
      }
    </section>
  )
}
