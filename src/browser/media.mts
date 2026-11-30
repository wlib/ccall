// Media over Cloudflare's SFU: one RTCPeerConnection and its one session, publishing this peer's tracks and pulling
// the room's. Every change to the connection is made one at a time. Publishing is this side's offer, the SFU's
// answer; pulling is the SFU's offer, this side's answer. A renegotiation that fails starts over in a new session,
// publishing and pulling again what was wanted; if that fails too, there's no connection, and the next change starts
// over the same way. Tracks are replaced in place, never stopped by this object, so a muted (disabled) track keeps
// the SFU from collecting it. A publication is a handle with its own `stop`, which does nothing once another
// publication has replaced it, so an old continuation can't stop newer media. Each new connection asks for the ICE
// servers, whose TURN credentials expire

import { r, type Read, type Write } from "bruh/reactive"
import { type Remote as Client, Refused } from "bruh/rpc"
import type { Description, IceServers, Negotiated, Remote, SfuFunctions } from "../common/api.mts"
import type { Kind, Track } from "../common/room.mts"

export type Sfu = Client<SfuFunctions>

export type Publication = {
  /** The session the tracks are published in, which a new session after a failure changes */
  session: Read<string | undefined>
  /** What's published, by name */
  tracks: Read<Track[]>
  /** Puts a track in place of the one of its kind, publishing that kind if it wasn't yet; the one published already is left */
  replace(kind: Kind, track: MediaStreamTrack | undefined): Promise<void>
  stop(): Promise<void>
}

const keyOf = ({ session, name }: Remote) => `${session}/${name}`

/** Waits for ICE candidates to be gathered, as the SFU takes no trickled ones, for at most a moment */
const gathered = (pc: RTCPeerConnection) =>
  new Promise<void>(resolve => {
    if (pc.iceGatheringState === "complete") return resolve()
    const done = () => {
      clearTimeout(timeout)
      pc.removeEventListener("icegatheringstatechange", changed)
      resolve()
    }
    const changed = () => pc.iceGatheringState === "complete" && done()
    const timeout = setTimeout(done, 1_500)
    pc.addEventListener("icegatheringstatechange", changed)
  })

const localOf = (pc: RTCPeerConnection): Description => {
  const { type, sdp } = pc.localDescription!
  return { type: type as Description["type"], sdp }
}

const failedOf = (negotiated: Negotiated) => negotiated.tracks.find(track => track.error)?.error

/**
 * ICE servers from `fetch`, kept until their credentials expire, less a margin to connect with them. Those without
 * a TTL, as STUN alone is when TURN isn't set up or failed, are fetched again each time
 */
export const freshIceServers = (fetch: () => Promise<IceServers>, margin = 60_000) => {
  let kept: { iceServers: RTCIceServer[]; until: number } | undefined
  return async (): Promise<RTCIceServer[]> => {
    if (kept && Date.now() < kept.until) return kept.iceServers
    const asked = Date.now()
    const { iceServers, ttl } = await fetch()
    kept = ttl === undefined ? undefined : { iceServers, until: asked + ttl * 1_000 - margin }
    return iceServers
  }
}

export const media = ({
  sfu,
  iceServers
}: {
  sfu: Sfu
  /** The ICE servers to connect with, asked for on each new connection */
  iceServers: () => Promise<RTCIceServer[]>
}) => {
  let pc: RTCPeerConnection | undefined
  let isClosed = false
  const session = r<string>()
  const state = r<RTCPeerConnectionState>("new")
  const error = r<unknown>()

  /** What's published, by kind */
  const published = new Map<
    Kind,
    { transceiver: RTCRtpTransceiver; name: string; track: MediaStreamTrack }
  >()
  const publishedTracks = r<Track[]>([])
  /** What's pulled, by remote, with the mid its transceiver has here */
  const pulled = new Map<string, { remote: Remote; mid: string }>()
  /** Each remote's track here, made once per remote and kept */
  const remoteTracks = new Map<string, Write<MediaStreamTrack | undefined>>()
  /** The remotes to pull, as last said */
  let wanted: Remote[] = []

  let tail: Promise<unknown> = Promise.resolve()
  /** Runs a change to the connection once every one before it is done */
  const serially = <T,>(change: () => Promise<T>): Promise<T> => {
    const run = tail.then(() => {
      if (isClosed) throw new Error("The call's media is closed")
      return change()
    })
    tail = run.catch(() => {})
    return run
  }

  const trackOf = (remote: Remote) => {
    const key = keyOf(remote)
    let track = remoteTracks.get(key)
    if (!track) remoteTracks.set(key, (track = r<MediaStreamTrack>()))
    return track
  }

  //#region The changes, each run serially

  const connect = async () => {
    pc?.close()
    pc = undefined
    session.value = undefined
    const servers = await iceServers()
    if (isClosed) throw new Error("The call's media is closed")
    const made = (pc = new RTCPeerConnection({ iceServers: servers, bundlePolicy: "max-bundle" }))
    made.addEventListener("connectionstatechange", () => {
      if (made !== pc) return
      state.value = made.connectionState
      if (made.connectionState === "failed")
        void serially(startOver).catch(failed => (error.value = failed))
    })
    try {
      session.value = (await sfu.open()).session
    } catch (failure) {
      // Without a session there's no connection to change, and the next change opens one again
      made.close()
      pc = undefined
      throw failure
    }
  }

  const push = async (tracks: { kind: Kind; track: MediaStreamTrack }[]) => {
    if (!tracks.length) return
    const connection = pc!
    const added = tracks.map(({ kind, track }) => {
      const transceiver = connection.addTransceiver(track, { direction: "sendonly" })
      const entry = { transceiver, name: `${kind}-${crypto.randomUUID()}`, track }
      published.set(kind, entry)
      return entry
    })
    await connection.setLocalDescription(await connection.createOffer())
    await gathered(connection)
    const answer = await sfu.push(
      session.peek()!,
      localOf(connection),
      added.map(({ transceiver, name }) => ({ mid: transceiver.mid!, name }))
    )
    const failure = failedOf(answer)
    if (failure || !answer.description)
      throw new Error(failure ?? "The SFU didn't answer the offer")
    await connection.setRemoteDescription(answer.description)
    publishedTracks.value = [...published].map(([kind, { name }]) => ({ kind, name }))
  }

  /** Takes the SFU's offer, if it made one, and answers it */
  const answerOffer = async (negotiated: Negotiated) => {
    if (!negotiated.renegotiate || !negotiated.description) return
    const connection = pc!
    await connection.setRemoteDescription(negotiated.description)
    await connection.setLocalDescription(await connection.createAnswer())
    await gathered(connection)
    await sfu.renegotiate(session.peek()!, localOf(connection))
  }

  const pull = async (remotes: Remote[]) => {
    if (!remotes.length) return
    const negotiated = await sfu.pull(session.peek()!, remotes)
    await answerOffer(negotiated)
    negotiated.tracks.forEach((track, i) => {
      // The SFU names each track it answers for, and otherwise answers them in the order asked
      const remote =
        remotes.find(remote => remote.session === track.session && remote.name === track.name) ??
        remotes[i]
      if (!remote || track.error || !track.mid) return
      pulled.set(keyOf(remote), { remote, mid: track.mid })
      trackOf(remote).value = pc!.getTransceivers().find(({ mid }) => mid === track.mid)
        ?.receiver.track
    })
  }

  /** Stops transceivers here, and closes their tracks at the SFU with an offer for the change */
  const closeMids = async (mids: string[]) => {
    if (!mids.length) return
    const connection = pc!
    for (const transceiver of connection.getTransceivers())
      if (transceiver.mid && mids.includes(transceiver.mid)) transceiver.stop()
    await connection.setLocalDescription(await connection.createOffer())
    await gathered(connection)
    const negotiated = await sfu.close(session.peek()!, mids, localOf(connection))
    if (negotiated.description?.type === "answer")
      await connection.setRemoteDescription(negotiated.description)
    else await answerOffer(negotiated)
  }

  /** Pulls what's wanted and isn't pulled, and closes what's pulled and isn't wanted */
  const reconcile = async () => {
    const keys = new Set(wanted.map(keyOf))
    const gone = [...pulled].filter(([key]) => !keys.has(key))
    for (const [key] of gone) {
      pulled.delete(key)
      remoteTracks.get(key)!.value = undefined
    }
    await closeMids(gone.map(([, { mid }]) => mid))
    await pull(wanted.filter(remote => !pulled.has(keyOf(remote))))
  }

  /** Forgets what's pulled, whose tracks end with their connection */
  const unpull = () => {
    pulled.clear()
    for (const track of remoteTracks.values()) track.value = undefined
  }

  /**
   * A new connection and session, with everything published and pulled again. If that fails, it leaves no
   * connection rather than one half negotiated, still meaning to publish what was, for the next change to start
   * over with
   */
  const startOver = async () => {
    const tracks = [...published].map(([kind, { track }]) => ({ kind, track }))
    unpull()
    try {
      await connect()
      await push(tracks)
      await reconcile()
      error.value = undefined
    } catch (failure) {
      pc?.close()
      pc = undefined
      session.value = undefined
      publishedTracks.value = []
      unpull()
      throw failure
    }
  }

  /**
   * A change, and if its negotiation fails, one try at starting over. A call the Worker refused (not this peer's,
   * too fast, malformed) is no failed negotiation, and a new session wouldn't change its answer
   */
  const changing = <T,>(change: () => Promise<T>) =>
    serially(async () => {
      try {
        return await change()
      } catch (failure) {
        error.value = failure
        if (isClosed || (failure instanceof Refused && failure.status < 500)) throw failure
        await startOver()
      }
    })

  //#endregion

  let current: Publication | undefined

  return {
    session: session as Read<string | undefined>,
    state: state as Read<RTCPeerConnectionState>,
    error: error as Read<unknown>,

    /**
     * Opens a session and publishes the tracks given, replacing any publication before
     * @returns the publication's handle
     */
    publish: async (
      tracks: Partial<Record<Kind, MediaStreamTrack>>,
      signal?: AbortSignal
    ): Promise<Publication> => {
      const publication: Publication = {
        session,
        tracks: publishedTracks,
        replace: (kind, track) =>
          changing(async () => {
            if (current !== publication || !track || published.get(kind)?.track === track) return
            if (!pc) await startOver()
            const kept = published.get(kind)
            if (kept) {
              kept.track = track
              await kept.transceiver.sender.replaceTrack(track)
            } else await push([{ kind, track }])
          }),
        stop: () =>
          serially(async () => {
            if (current !== publication) return
            current = undefined
            const mids = [...published.values()].flatMap(({ transceiver }) =>
              transceiver.mid ? [transceiver.mid] : []
            )
            published.clear()
            publishedTracks.value = []
            if (pc) await closeMids(mids).catch(() => {})
          })
      }
      await current?.stop()
      current = publication
      try {
        await changing(async () => {
          signal?.throwIfAborted()
          if (!pc) await startOver()
          await push(
            Object.entries(tracks).flatMap(([kind, track]) =>
              track ? [{ kind: kind as Kind, track }] : []
            )
          )
        })
      } catch (failure) {
        // Its caller is told nothing's published, so nothing of it is later
        if (current === publication) {
          current = undefined
          published.clear()
        }
        throw failure
      }
      signal?.throwIfAborted()
      return publication
    },

    /** Says which remote tracks to pull: those newly wanted are pulled, and those no longer are closed */
    want: (remotes: Remote[]) => {
      wanted = remotes
      void changing(() => (pc ? reconcile() : startOver())).catch(failure => (error.value = failure))
    },

    /** A remote track as it's pulled here, or undefined while it isn't */
    track: (remote: Remote): Read<MediaStreamTrack | undefined> => trackOf(remote),

    close: () => {
      isClosed = true
      current = undefined
      pc?.close()
      pc = undefined
      for (const track of remoteTracks.values()) track.value = undefined
    }
  }
}

export type Media = ReturnType<typeof media>
