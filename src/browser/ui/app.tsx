// The room's page: a lobby to choose devices and a name, then the call

import { r, watch, untrack, runIn, Scope, type Read } from "bruh/reactive"
import { remote } from "bruh/rpc"
import type { ApiFunctions } from "../../common/api.mts"
import { parseName } from "../../common/room.mts"
import { call } from "../call.mts"
import { connectRoom } from "../connection.mts"
import { freshIceServers } from "../media.mts"
import { audioContext, inputs as makeInputs, remembered } from "../inputs.mts"
import { recorder } from "../recording.mts"
import { ringing } from "../ring.mts"
import { Devices, Switches } from "./devices.tsx"
import { Stage } from "./stage.tsx"
import { streamOf } from "./video.tsx"

/** Whether the browser says it's online, as that changes */
const onLine = () => {
  const online = r(navigator.onLine)
  const changed = () => (online.value = navigator.onLine)
  addEventListener("online", changed)
  addEventListener("offline", changed)
  return online as Read<boolean>
}

const messageOf = (error: unknown) =>
  error === undefined ? "" : error instanceof Error ? error.message : String(error)

export const App = ({ id }: { id: string }) => {
  const room = connectRoom(id)
  const { identity, stop } = room
  // As this connection's peer, as TURN credentials are given to a peer in the room alone
  const api = remote<ApiFunctions>(`/c/${id}/api`, {
    headers: (): Record<string, string> => {
      const me = identity.peek()
      return me ? { authorization: `Bearer ${me.peer}:${me.secret}` } : {}
    }
  })
  // The camera, the microphone and recording them last from the lobby through the call, as joining publishes the
  // lobby's own tracks, until Leave. After leaving there's no lobby, only a reload to join again, so the preview ends
  // with the call
  const capture = new Scope()
  const inputs = runIn(capture, makeInputs)
  const name = remembered("ccall-name")
  const isWanted = r(false)
  const hasLeft = r(false)
  const online = onLine()
  const me = r(() => identity.value?.peer)
  const peers = r(() => room.state.value.peers)
  const ids = r(() => Object.keys(peers.value), { isEqual: (a, b) => a.join() === b.join() })
  const inCall = call({
    id,
    room,
    inputs,
    name: r(() => name.value ?? ""),
    isWanted,
    iceServers: freshIceServers(() =>
      api.iceServers().catch(() => ({ iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] }))
    )
  })
  const rings = ringing({ id, room, pushKey: () => api.pushKey() })
  const recording = runIn(capture, () =>
    recorder(() =>
      [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(
        track => track !== undefined
      )
    )
  )
  const self = streamOf(() => [inputs.camera.track.value])

  // Granted already, the camera and microphone are on from the start
  watch([inputs.camera.permission, inputs.microphone.permission], () => {
    if (
      inputs.camera.permission.peek() === "granted" ||
      inputs.microphone.permission.peek() === "granted"
    )
      void inputs.start()
  })

  // Someone joining while this page is out of view is a notification, closed once it's back in view
  let seen = new Set<string>()
  watch([ids], () => {
    const keys = ids.peek()
    const joined = keys.filter(peer => !seen.has(peer) && peer !== untrack(() => me.value))
    seen = new Set(keys)
    if (
      !joined.length ||
      document.visibilityState === "visible" ||
      !isWanted.peek() ||
      Notification.permission !== "granted"
    )
      return
    const notification = new Notification(
      `📞 ${joined.map(peer => room.state.peek().peers[peer]?.name).join(", ")} joined`,
      { silent: false, requireInteraction: true }
    )
    document.addEventListener(
      "visibilitychange",
      () => document.visibilityState === "visible" && notification.close()
    )
  })

  const others = r(() => ids.value.filter(peer => peer !== me.value).length)
  const status = r(() =>
    hasLeft.value
      ? "You left the call"
      : !identity.value
        ? online.value
          ? "Connecting…"
          : "This room needs a connection. It joins once you're back online."
        : inCall.status.value ||
          messageOf(inCall.media.value?.error.value) ||
          rings.status.value ||
          (others.value === 0
            ? "No one else is here"
            : others.value === 1
              ? "1 other person here"
              : `${others.value} other people here`)
  )

  const join = (event: SubmitEvent) => {
    event.preventDefault()
    // Both need a click: sound, and asking to notify
    audioContext()
    if ("Notification" in globalThis && Notification.permission === "default")
      void Notification.requestPermission()
    void inputs.start()
    isWanted.value = true
  }

  const leave = () => {
    isWanted.value = false
    hasLeft.value = true
    // Closing the socket is leaving: the actor drops a peer whose connection is gone
    stop()
    // The camera and microphone go off, and a recording stops, still to be saved
    capture.dispose()
  }

  const copyLink = () => void navigator.clipboard?.writeText(location.href)

  const Lobby = () => (
    <form
      class="lobby"
      onsubmit={join}
    >
      <Devices inputs={inputs} />
      <label class="name">
        <span>Your name</span>
        <input
          name="name"
          required
          maxlength={40}
          autocomplete="nickname"
          value={name.peek() ?? ""}
          oninput={event => (name.value = event.currentTarget.value)}
        />
      </label>
      <button
        type="submit"
        class="primary"
      >
        Join
      </button>
    </form>
  )

  const settingsOpen = r(false)

  const Call = () => (
    <div class="call">
      <Stage
        peers={peers}
        me={me}
        media={inCall.media}
        self={self}
        speaker={inputs.speaker}
      />
      <footer class="toolbar">
        <Switches inputs={inputs} />
        <button
          type="button"
          onclick={() => void rings.ring()}
        >
          Ring the room
        </button>
        {() =>
          rings.isAvailable.value ? (
            <button
              type="button"
              onclick={() =>
                void (rings.isSubscribed.value ? rings.unsubscribe() : rings.subscribe())
              }
            >
              {() => (rings.isSubscribed.value ? "Stop ringing me here" : "Ring me here")}
            </button>
          ) : null
        }
        {() =>
          recording.isSupported ? (
            <button
              type="button"
              onclick={() =>
                recording.state.value === "recording" ? recording.stop() : recording.start()
              }
            >
              {() =>
                recording.state.value === "recording"
                  ? `Stop recording (${recording.seconds.value} s)`
                  : "Record"
              }
            </button>
          ) : null
        }
        {() =>
          recording.url.value ? (
            <a
              href={recording.url.value}
              download="ccall.webm"
            >
              Save recording
            </a>
          ) : null
        }
        <details
          class="settings"
          ontoggle={event => (settingsOpen.value = event.currentTarget.open)}
        >
          <summary>Devices</summary>
          <div class="panel">
            {() => (settingsOpen.value ? <Devices inputs={inputs} /> : null)}
            <label class="name">
              <span>Your name</span>
              <input
                maxlength={40}
                value={name.peek() ?? ""}
                onchange={event => {
                  const peer = me.peek()
                  name.value = event.currentTarget.value
                  try {
                    // The field's last name is what's proposed, so one replaced or lost needs no word
                    if (peer) void room.propose({ kind: "rename", name: parseName(event.currentTarget.value) })
                  } catch {
                    // A name the model won't take stays here, unsent
                  }
                }}
              />
            </label>
          </div>
        </details>
        <button
          type="button"
          class="leave"
          onclick={leave}
        >
          Leave
        </button>
      </footer>
    </div>
  )

  return [
    <header>
      <div class="status">{status}</div>
      <button
        type="button"
        class="pill"
        onclick={copyLink}
        title="Copy the room's link"
      >
        Room: <span>{id}</span>
      </button>
    </header>,
    <main>
      {() =>
        hasLeft.value ? (
          <p class="note">
            <a href={location.href}>Join again</a> or <a href="/new">start a new room</a>
            {() =>
              recording.url.value ? (
                <span>
                  .{" "}
                  <a
                    href={recording.url.value}
                    download="ccall.webm"
                  >
                    Save the recording
                  </a>
                </span>
              ) : null
            }
          </p>
        ) : isWanted.value ? (
          <Call />
        ) : (
          <Lobby />
        )
      }
    </main>
  ]
}
