// Being in the call: while the person wants to be, there's a connection, and the link has the room's key, join the
// room as that connection's peer; and while the room as the actor decided it has this peer in it, connect directly
// to everyone else in it, sending the camera and microphone. So the connections last exactly as long as the
// membership: a new connection to the room is a new peer, which joins anew, and one the actor drops, or that's no
// longer wanted, has its connections closed with it. What's sent follows each input's track, so a camera granted
// or chosen later is sent too
import { r, watch, own, type Read } from "bruh/reactive"
import type { Identity, Room } from "./connection.mts"
import type { Inputs } from "./inputs.mts"
import { type Media, mesh } from "./media.mts"

export const call = ({
  id,
  room,
  inputs,
  name,
  isWanted,
  iceServers,
  key,
  refused = () => {}
}: {
  id: string
  room: Pick<Room, "decided" | "identity" | "propose" | "signal" | "signals">
  inputs: Inputs
  name: Read<string>
  /** Whether to be in the call: from opening the link until a refusal or Leave */
  isWanted: Read<boolean>
  /** The ICE servers to connect with, asked for on each new connection */
  iceServers: () => Promise<RTCIceServer[]>
  /** The room's key, from the secret in its link, without which there's no joining */
  key: Promise<CryptoKey> | undefined
  /** Called with why the room refused a join, as when it's full */
  refused?: (reason: string) => void
}) => {
  const current = r<Media>()
  /** This connection's peer, while the room as decided has it */
  const member = r(() => {
    const me = room.identity.value
    return me && Object.hasOwn(room.decided.value.peers, me.peer) ? me : undefined
  })

  // Each connection joins as itself, once wanted
  watch([room.identity, isWanted], () => {
    if (!room.identity.peek() || !isWanted.peek() || !key) return
    // A join a newer one replaced leaves the newer to say how it went, and one whose connection is gone is made again
    // once the next connection says who it is
    void room.propose({ kind: "join", name: name.peek() }).then(outcome => {
      if (outcome.kind === "refused") refused(outcome.reason)
    })
  })

  // One mesh per membership, while wanted, and what it made in its run goes with it
  watch([member, isWanted], () => {
    const me: Identity | undefined = member.peek()
    if (!me || !isWanted.peek() || !key) return
    const made = mesh({ room: id, me: me.peer, key, iceServers, signal: room.signal })
    current.value = made
    own(room.signals(made.hear))
    watch([room.decided], () => made.peers(Object.keys(room.decided.peek().peers)))
    for (const input of [inputs.camera, inputs.microphone])
      watch([input.track], () => made.send(input.kind, input.track.peek()))
    return () => {
      made.close()
      if (current.peek() === made) current.value = undefined
    }
  })

  return {
    /** This connection's peer, while the room as decided has it */
    member,
    /** This membership's connections, while there are any */
    media: current as Read<Media | undefined>
  }
}
