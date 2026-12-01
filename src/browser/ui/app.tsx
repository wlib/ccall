// The room's page, made of three machines and what renders them: the phase (phase.mts) says whether this is the
// call, or a sentence instead of it; each input's machine (device.mts, run by inputs.mts) says what the camera and
// microphone are doing; and each other person's connection (peer.mts, run by media.mts) says how their tile is.
// Opening the link is joining: the camera and microphone are asked for at once, together, so the browser's own
// prompt is all anyone sees, and the call shows and works meanwhile, sending what's allowed as soon as it is. The
// phase's effects follow it: wanting to be in the call is the call's input, and leaving closes the socket and the
// camera. The views render what's derived from these, and send events back

import { r, watch, untrack, runIn, Scope, type Read } from "bruh/reactive"
import { remote } from "bruh/rpc"
import type { ApiFunctions } from "../../common/api.mts"
import { parseName } from "../../common/room.mts"
import { call } from "../call.mts"
import { connectRoom } from "../connection.mts"
import { freshIceServers } from "../media.mts"
import { INCOMPLETE, type Phase, type PhaseEvent, isWanted, opened, refusalOf, statusOf, stepPhase } from "../phase.mts"
import { keepSecret, keyOf } from "../secret.mts"
import { inputs as makeInputs, remembered } from "../inputs.mts"
import { recorder } from "../recording.mts"
import { ringing } from "../ring.mts"
import { Call } from "./call.tsx"
import { Header, Message } from "./chrome.tsx"

/** Whether the browser says it's online, as that changes */
const onLine = () => {
  const online = r(navigator.onLine)
  const changed = () => (online.value = navigator.onLine)
  addEventListener("online", changed)
  addEventListener("offline", changed)
  return online as Read<boolean>
}

/** What anyone is called who hasn't said */
export const GUEST = "Guest"

export const App = ({ id, secret }: { id: string; secret: string | undefined }) => {
  const key = secret === undefined ? undefined : keyOf(secret)
  const phase = r<Phase>(opened(key !== undefined))
  const send = (event: PhaseEvent) => {
    phase.value = stepPhase(phase.peek(), event)
  }
  // So this device can open the room again without the whole link, as a ring opens it
  if (secret) keepSecret(id, secret)

  const room = connectRoom(id)
  const { identity } = room
  // As this connection's peer, as TURN credentials are given to a peer in the room alone
  const api = remote<ApiFunctions>(`/c/${id}/api`, {
    headers: (): Record<string, string> => {
      const me = identity.peek()
      return me ? { authorization: `Bearer ${me.peer}:${me.secret}` } : {}
    }
  })
  // The camera, the microphone and recording them last until Leave, after which there's only Rejoin, a reload
  const capture = new Scope()
  const inputs = runIn(capture, makeInputs)
  const name = remembered("ccall-name")
  const online = onLine()
  const me = r(() => identity.value?.peer)
  const peers = r(() => room.state.value.peers)
  const ids = r(() => Object.keys(peers.value), { isEqual: (a, b) => a.join() === b.join() })
  const others = r(() => ids.value.filter(peer => peer !== me.value), { isEqual: (a, b) => a.join() === b.join() })
  const inCall = call({
    id,
    room,
    inputs,
    name: r(() => name.value || GUEST),
    isWanted: r(() => isWanted(phase.value)),
    iceServers: freshIceServers(() =>
      api.iceServers().catch(() => ({ iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] }))
    ),
    key,
    refused: reason => send({ kind: "refused", reason })
  })
  const rings = ringing({ id, room, pushKey: () => api.pushKey() })
  const recording = runIn(capture, () =>
    recorder(() => [inputs.camera.track.peek(), inputs.microphone.track.peek()].filter(track => track !== undefined))
  )

  // Both at once, so it's one prompt, and nothing to read first: the browser's own prompt is the only question. A link
  // that can't join turns on nothing, not even a camera allowed already, which would otherwise be asked for at once
  if (key) void inputs.start()
  else capture.dispose()

  watch([inCall.member], () => send({ kind: "member", isMember: !!inCall.member.peek() }))

  // Leaving is closing the socket, as the actor drops a peer whose connection is gone, and the camera and
  // microphone go off, and a recording stops, still to be saved
  watch([phase], () => {
    if (phase.peek().kind !== "left") return
    room.stop()
    capture.dispose()
  })

  // Someone joining while this page is out of view is a notification, where they're allowed already, closed once the
  // page is back in view
  let seen = new Set<string>()
  watch([ids], () => {
    const keys = ids.peek()
    const joined = keys.filter(peer => !seen.has(peer) && peer !== untrack(() => me.value))
    seen = new Set(keys)
    if (
      !joined.length ||
      document.visibilityState === "visible" ||
      !isWanted(phase.peek()) ||
      !("Notification" in globalThis) ||
      Notification.permission !== "granted"
    )
      return
    const notification = new Notification(
      `${new Intl.ListFormat("en").format(joined.map(peer => room.state.peek().peers[peer]?.name ?? GUEST))} joined`,
      { silent: false, requireInteraction: true }
    )
    document.addEventListener(
      "visibilitychange",
      () => document.visibilityState === "visible" && notification.close(),
      { once: true }
    )
  })

  const status = r(() =>
    statusOf({
      phase: phase.value,
      isConnected: !!identity.value,
      isOnline: online.value,
      others: others.value.length
    })
  )

  const rename = (given: string) => {
    const trimmed = given.trim()
    name.value = trimmed || undefined
    try {
      // The field's last name is what's proposed, so one replaced or lost needs no word
      if (me.peek()) void room.propose({ kind: "rename", name: parseName(trimmed || GUEST) })
    } catch {
      // A name the model won't take stays here, unsent
    }
  }

  /** Which view is shown, which changes only when the view does, so the call stays put as its membership changes */
  const shown = r(() => (isWanted(phase.value) ? "call" : phase.value.kind))

  return [
    <Header status={status} />,
    <main>
      {() => {
        const view = shown.value
        // Made untracked, so nothing a view reads as it's made renders it anew: only a change of view does
        return untrack(() => {
          const now = phase.peek()
          if (view === "call")
            return (
              <Call
                inputs={inputs}
                others={others}
                peers={peers}
                media={inCall.media}
                name={name}
                rename={rename}
                rings={rings}
                recording={recording}
                leave={() => send({ kind: "leave" })}
              />
            )
          // A reload, as a link to this address with its fragment would go nowhere
          if (now.kind === "left")
            return (
              <Message
                title="You left the call"
                action={{ label: "Rejoin", onclick: () => location.reload() }}
                recording={recording}
              />
            )
          if (now.kind === "refused")
            return (
              <Message
                title={refusalOf(now.reason)}
                action={{ label: "Try again", onclick: () => send({ kind: "retry" }) }}
              />
            )
          return <Message title={INCOMPLETE} />
        })
      }}
    </main>
  ]
}
