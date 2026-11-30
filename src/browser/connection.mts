// The room as this page sees it: a socket to the room's actor (bruh/socket), and a replica of the room the actor
// decides (bruh/replica, bruh/propose), shown with what this page has proposed and the actor hasn't answered yet. The
// actor says who this connection is in the first message on each socket, so the identity follows the socket: a new
// socket is a new peer, whose queue starts empty, so nothing proposed as one peer is ever sent as another. Signals
// to and from other peers go over the same socket, which the actor passes on as they are

import { r, watch, Scope, runIn, type Read, type Stop } from "bruh/reactive"
import { type Queue, propose, proposing } from "bruh/propose"
import { replica } from "bruh/replica"
import { connected } from "bruh/socket"
import { type Command, type RoomState, type SignalTo, commanded, keyOf } from "../common/room.mts"

export type Identity = { peer: string; secret: string }

const EMPTY: Queue<RoomState, Command> = { state: { peers: {} }, v: 0, n: 0, pending: {}, refused: {} }

export const connectRoom = (id: string) => {
  const scope = new Scope()
  const identity = r<Identity>()
  const hearing = new Set<(from: string, data: unknown) => void>()
  const { socket, room } = runIn(scope, () => {
    // Its keepalive is answered by the actor's auto-response, without waking it
    const socket = connected(`/c/${id}/sync`)
    const room = replica(proposing(commanded), {
      initial: EMPTY,
      // Sent once the actor has said who this connection is, and answered on the socket
      send: sent => void (identity.peek() && socket.peek()?.send(JSON.stringify(sent)))
    })
    return { socket, room }
  })

  runIn(scope, () =>
    watch([socket], () => {
      const open = socket.peek()
      identity.value = undefined
      if (!open) return
      const heard = (event: MessageEvent) => {
        let message: unknown
        try {
          message = JSON.parse(String(event.data))
        } catch {
          return
        }
        const { kind, peer, secret, from, data } = Object(message) as Record<string, unknown>
        if (kind === "hello" && typeof peer === "string" && typeof secret === "string") {
          identity.value = { peer, secret }
          // What's pending from before any connection is this peer's; from another connection, it was another's
          void room
            .edit(queue =>
              queue.as === undefined ? { ...queue, as: peer }
              : queue.as === peer ? queue
              : { ...EMPTY, state: queue.state, v: queue.v, as: peer }
            )
            .then(() => room.sync())
        } else if (identity.peek() && kind === "signal" && typeof from === "string")
          for (const f of hearing) f(from, data)
        else if (identity.peek() && Object(message).state !== undefined) void room.take(message as never)
      }
      open.addEventListener("message", heard)
      return () => open.removeEventListener("message", heard)
    })
  )

  return {
    /** The room as the actor last said it, with what's pending here over it */
    state: room.value,
    /** The room as the actor last said it */
    decided: r(() => room.doc.value.state),
    /** Who this connection is while it's connected, and undefined while it isn't */
    identity: identity as Read<Identity | undefined>,
    /** Proposes a command to the actor, in place of any of its kind still pending, giving its outcome */
    propose: (command: Command) => room.edit(queue => propose(queue, keyOf(command), command)),
    /** Sends a signal to another peer in the room, while connected, which the actor passes on without reading it */
    signal: (to: string, data: unknown) => {
      if (identity.peek())
        socket.peek()?.send(JSON.stringify({ kind: "signal", to, data } satisfies SignalTo))
    },
    /** Calls `f` with each signal another peer sends this one, until stopped */
    signals: (f: (from: string, data: unknown) => void): Stop => {
      hearing.add(f)
      return () => void hearing.delete(f)
    },
    stop: () => scope.dispose()
  }
}

export type Room = ReturnType<typeof connectRoom>
