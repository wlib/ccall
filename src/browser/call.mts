// Being in the call: while the person wants to be and there's a connection, join the room as that connection's
// peer; and while the room as the actor decided it has this peer in it, publish the camera and microphone on the
// SFU, tell the room the session and tracks, and pull everyone else's. So the SFU session lasts exactly as long as the
// membership: a new connection is a new peer, which joins anew, and one the actor drops, or that's no longer wanted,
// has its media closed with it. What's published follows each input's track from the moment it's published, so a
// camera granted while publishing is published too. A refusal stops the publication
import { r, watch, Scope, type Read } from "bruh/reactive"
import { remote } from "bruh/rpc"
import type { Remote, SfuFunctions } from "../common/api.mts"
import type { RoomState } from "../common/room.mts"
import type { Identity, Room } from "./connection.mts"
import type { Inputs } from "./inputs.mts"
import { type Media, media } from "./media.mts"

/** Every track the room's other peers publish */
export const remotesOf = (state: RoomState, me: string): Remote[] =>
  Object.entries(state.peers).flatMap(([peer, { session, tracks }]) =>
    peer === me || !session ? [] : tracks.map(({ name }) => ({ session, name }))
  )

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const call = ({
  id,
  room,
  inputs,
  name,
  isWanted,
  iceServers
}: {
  id: string
  room: Pick<Room, "decided" | "identity" | "propose">
  inputs: Inputs
  name: Read<string>
  /** Whether to be in the call: the person pressed Join */
  isWanted: Read<boolean>
  /** The ICE servers to connect with, asked for on each new connection */
  iceServers: () => Promise<RTCIceServer[]>
}) => {
  const status = r("")
  const current = r<Media>()
  /** This connection's peer, while the room as decided has it */
  const member = r(() => {
    const me = room.identity.value
    return me && Object.hasOwn(room.decided.value.peers, me.peer) ? me : undefined
  })

  // Each connection joins as itself, once wanted
  watch([room.identity, isWanted], () => {
    if (!room.identity.peek() || !isWanted.peek()) return
    status.value = "Joining…"
    // A join a newer one replaced leaves the newer to say how it went, and one whose connection is gone is made again
    // once the next connection says who it is
    void room.propose({ kind: "join", name: name.peek() }).then(outcome => {
      if (outcome.kind === "refused") status.value = outcome.reason
      else if (outcome.kind === "accepted") status.value = ""
    })
  })

  const run = async (me: Identity, lifetime: Scope) => {
    const { signal } = lifetime
    const until = (cleanup: () => void) => lifetime.own(cleanup)
    const sfu = remote<SfuFunctions>(`/c/${id}/sfu`, {
      headers: { authorization: `Bearer ${me.peer}:${me.secret}` },
      signal
    })
    const made = media({ sfu, iceServers })
    until(() => made.close())
    current.value = made
    until(() => {
      if (current.peek() === made) current.value = undefined
    })

    // Everyone else's tracks, pulled as they come and closed as they go
    until(watch([room.decided], () => made.want(remotesOf(room.decided.peek(), me.peer))))

    const publication = await made.publish(
      { video: inputs.camera.track.peek(), audio: inputs.microphone.track.peek() },
      signal
    )
    until(() => void publication.stop().catch(() => {}))
    // Each input followed from here, its first run included, so a track that came while publishing is published
    for (const input of [inputs.camera, inputs.microphone])
      until(
        watch(
          [input.track],
          () => void publication.replace(input.kind, input.track.peek()).catch(() => {})
        )
      )

    // What's published, told to the room whenever it changes, as after a new session
    until(
      watch([publication.session, publication.tracks], () => {
        const session = publication.session.peek()
        if (!session) return
        void room.propose({ kind: "tracks", session, tracks: publication.tracks.peek() }).then(outcome => {
          if (outcome.kind !== "refused") return
          status.value = outcome.reason
          void publication.stop().catch(() => {})
        })
      })
    )
  }

  // One lifetime per membership, while wanted
  watch([member, isWanted], () => {
    const me = member.peek()
    if (!me || !isWanted.peek()) return
    const lifetime = new Scope(null)
    run(me, lifetime).catch(error => {
      if (!lifetime.signal.aborted) status.value = reasonOf(error)
    })
    return () => lifetime.dispose()
  })

  return {
    /** What's wrong with being in the call, if anything */
    status: status as Read<string>,
    /** This lifetime's media, while there is one */
    media: current as Read<Media | undefined>
  }
}
