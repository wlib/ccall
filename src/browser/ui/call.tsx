// In the call: the stage; under it, what's going on with your camera and microphone, and while no one else is here,
// the link to send; and a bar of controls, each with its word, with the rest in a sheet: the devices, your name,
// being rung here, and recording

import { r, watch, type Read, type Write } from "bruh/reactive"
import type { Peer } from "../../common/room.mts"
import { recordWith } from "../device.mts"
import type { Inputs } from "../inputs.mts"
import type { Media } from "../media.mts"
import type { recorder } from "../recording.mts"
import type { ringing } from "../ring.mts"
import { Control, Icon, Share } from "./chrome.tsx"
import { DeviceChoices, SelfNote, Preview, Toggle } from "./devices.tsx"
import { Stage } from "./stage.tsx"
import { streamOf } from "./video.tsx"

export type Rings = Pick<
  ReturnType<typeof ringing>,
  "isAvailable" | "isSubscribed" | "status" | "subscribe" | "unsubscribe" | "ring"
>

export type Recording = ReturnType<typeof recorder>

/** Recording this device's camera and microphone, and saving what was recorded */
const Record = ({ inputs, recording }: { inputs: Inputs; recording: Recording }) => {
  const isRecording = r(() => recording.state.value === "recording")
  const label = r(() =>
    isRecording.value
      ? `Stop recording (${recording.seconds.value} s)`
      : recordWith([
          { name: "camera", device: inputs.camera.state.value },
          { name: "microphone", device: inputs.microphone.state.value }
        ])
  )
  return (
    <div class="row">
      <button
        type="button"
        class={{ button: true, recording: isRecording }}
        onclick={() => (isRecording.peek() ? recording.stop() : recording.start())}
      >
        <Icon name="record" />
        {label}
      </button>
      {() =>
        recording.url.value ? (
          <a
            class="button"
            href={recording.url.value}
            download="ccall.webm"
          >
            <Icon name="save" />
            Save
          </a>
        ) : null
      }
    </div>
  )
}

export const Call = ({
  inputs,
  others,
  peers,
  media,
  name,
  rename,
  rings,
  recording,
  leave
}: {
  inputs: Inputs
  others: Read<string[]>
  peers: Read<Record<string, Peer>>
  media: Read<Pick<Media, "link"> | undefined>
  name: Write<string | undefined>
  rename: (name: string) => void
  rings: Rings
  recording: Recording
  leave: () => void
}) => {
  let sheet: HTMLDialogElement | undefined
  const isOpen = r(false)
  const isAlone = r(() => others.value.length === 0)
  // What ringing says, shown for a few seconds, and kept as it fades
  const isToastShown = r(false)
  watch([rings.status], () => {
    isToastShown.value = !!rings.status.peek()
    const shown = setTimeout(() => (isToastShown.value = false), 4_000)
    return () => clearTimeout(shown)
  })
  return (
    <div class="call">
      <Stage
        others={others}
        peers={peers}
        link={peer => r(() => media.value?.link(peer))}
        self={{
          stream: streamOf(() => [inputs.camera.track.value]),
          name,
          rename,
          camera: inputs.camera.state,
          microphone: inputs.microphone.state
        }}
        speaker={inputs.speaker}
      />
      <div class="notes">
        <SelfNote inputs={inputs} />
        {() =>
          isAlone.value ? (
            <div class="note invite">
              <p>Send this link to the people you want to call.</p>
              <Share isLarge />
            </div>
          ) : null
        }
      </div>
      <p
        class={{ toast: true, shown: isToastShown }}
        role="status"
      >
        {rings.status}
      </p>
      <nav
        class="controls"
        aria-label="Call"
      >
        <Toggle input={inputs.microphone} />
        <Toggle input={inputs.camera} />
        <Control
          icon="bell"
          label="Ring"
          onclick={() => void rings.ring()}
        />
        <Control
          icon="more"
          label="More"
          onclick={() => {
            sheet?.showModal()
            isOpen.value = true
          }}
        />
        <Control
          icon="leave"
          label="Leave"
          tone="leave"
          onclick={leave}
        />
      </nav>
      <dialog
        class="sheet"
        aria-label="More"
        onclose={() => (isOpen.value = false)}
        onclick={event => event.target === event.currentTarget && event.currentTarget.close()}
        bruh={{ ref: dialog => (sheet = dialog) }}
      >
        <div class="sheet-body">
          <header class="sheet-head">
            <h2>More</h2>
            <button
              type="button"
              class="round"
              aria-label="Close"
              onclick={() => sheet?.close()}
            >
              <Icon name="close" />
            </button>
          </header>
          {/* The preview and its meter only while it's open, as the meter samples every frame */}
          {() => (isOpen.value ? <Preview inputs={inputs} /> : null)}
          <DeviceChoices inputs={inputs} />
          <label class="field">
            <span>Your name</span>
            <input
              maxlength={40}
              autocomplete="nickname"
              placeholder="Guest"
              value={r(() => name.value ?? "")}
              onchange={event => rename(event.currentTarget.value)}
            />
          </label>
          {() =>
            rings.isAvailable.value ? (
              <label class="switch">
                <span>
                  <strong>Ring me here</strong>
                  <span class="muted">When someone rings this room, this device gets a notification.</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={rings.isSubscribed}
                  onchange={event => void (event.currentTarget.checked ? rings.subscribe() : rings.unsubscribe())}
                />
              </label>
            ) : null
          }
          {recording.isSupported ? (
            <Record
              inputs={inputs}
              recording={recording}
            />
          ) : null}
        </div>
      </dialog>
    </div>
  )
}
