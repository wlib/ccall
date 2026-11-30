// Media peer to peer: one RTCPeerConnection to each other peer in the room, so each pair's media is encrypted end to
// end by DTLS-SRTP, and none of it passes through the server, which relays only the signals each pair negotiates
// with. Every description goes with a MAC under the room's key (secret.mts), and one whose MAC doesn't hold is
// refused: its connection is closed, the other side is told, and both show it, as its fingerprint may be a
// stranger's. Negotiation is "perfect negotiation": either side offers whenever its connection needs it, and when
// both offer at once the polite side (the lower peer id) gives way. Every connection opens a data channel, which
// carries nothing, so each pair negotiates and connects whether or not either sends anything, and its state means
// something. Each connection's steps, what it hears and what it sends, run one at a time and in order, so a
// candidate is never sent ahead of its description, nor added before the description it's for. An offer that goes
// unanswered, as one the relay dropped, is rolled back and made again; a connection that fails restarts ICE with
// servers asked for anew, as TURN credentials expire. Tracks are replaced in place, so a camera switched, or turned
// off (disabled), renegotiates nothing; a kind sent for the first time is added to every connection, which
// renegotiates. Every peer sends to every other, so a call is for a handful of people.

import { r, type Read, type Write } from "bruh/reactive"
import type { IceServers } from "../common/api.mts"
import type { Kind } from "../common/room.mts"
import { isSigned, sign } from "./secret.mts"

export type Description = { type: "offer" | "answer"; sdp: string }

/**
 * What one peer sends another through the room: a description with its MAC, an ICE candidate, or that it refused the
 * other's description. A refusal is unsigned, as a server could stop a call anyway
 */
export type Signal =
  | { description: Description; mac: string }
  | { candidate: RTCIceCandidateInit }
  | { refused: true }

const isNullable = (x: unknown, type: "string" | "number") =>
  x === undefined || x === null || typeof x === type

/** A signal, as anyone in the room may send one, or undefined where it isn't one */
export const parseSignal = (x: unknown): Signal | undefined => {
  const { description, mac, candidate, refused } = Object(x) as Record<string, unknown>
  if (refused === true) return { refused }
  if (typeof mac === "string") {
    const { type, sdp } = Object(description) as Record<string, unknown>
    return (type === "offer" || type === "answer") && typeof sdp === "string"
      ? { description: { type, sdp }, mac }
      : undefined
  }
  const init = Object(candidate) as Record<string, unknown>
  return typeof init.candidate === "string" &&
    isNullable(init.sdpMid, "string") &&
    isNullable(init.sdpMLineIndex, "number") &&
    isNullable(init.usernameFragment, "string")
    ? { candidate: init as RTCIceCandidateInit }
    : undefined
}

/** Why a connection is refused when a description's MAC doesn't hold */
export const UNVERIFIED =
  "Not verified: their link has another key, or something between you changed the connection"

/** A connection to another peer, as this page shows it */
export type Link = {
  /** The peer's tracks, as they arrive */
  tracks: Read<MediaStreamTrack[]>
  state: Read<RTCPeerConnectionState>
  /** Why the connection was refused, if it was */
  refused: Read<string | undefined>
}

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

/** Puts a track on the connection's sender of its kind, or adds one, which renegotiates */
const put = (pc: RTCPeerConnection, track: MediaStreamTrack) => {
  const sender = pc.getSenders().find(sender => sender.track?.kind === track.kind)
  return sender ? sender.replaceTrack(track) : void pc.addTrack(track)
}

export const mesh = ({
  room,
  me,
  key,
  iceServers,
  signal,
  patience = 10_000
}: {
  /** The room's id */
  room: string
  /** This page's peer */
  me: string
  /** The room's key, from the secret in its link */
  key: Promise<CryptoKey>
  /** The ICE servers to connect with, asked for on each new connection and each ICE restart */
  iceServers: () => Promise<RTCIceServer[]>
  /** Sends a signal to a peer, through the room */
  signal: (to: string, signal: Signal) => void
  /** ms an offer waits for its answer before it's made again */
  patience?: number
}) => {
  /** What's sent to everyone, by kind */
  const local = new Map<Kind, MediaStreamTrack>()
  const connections = new Map<string, ReturnType<typeof connect>>()
  /** What each peer's connection shows, made once per peer and kept */
  const links = new Map<
    string,
    {
      tracks: Write<MediaStreamTrack[]>
      state: Write<RTCPeerConnectionState>
      refused: Write<string | undefined>
    }
  >()
  let isClosed = false

  const linkOf = (peer: string) => {
    let link = links.get(peer)
    if (!link)
      links.set(peer, (link = { tracks: r<MediaStreamTrack[]>([]), state: r("new"), refused: r() }))
    return link
  }

  const connect = (peer: string) => {
    const link = linkOf(peer)
    const isPolite = me < peer
    let isStopped = false
    let pc: RTCPeerConnection | undefined

    const made = (async () => {
      const servers = await iceServers()
      if (isStopped) throw new Error("The connection is closed")
      const connection = (pc = new RTCPeerConnection({ iceServers: servers }))
      connection.addEventListener("negotiationneeded", () => step(offer))
      connection.addEventListener(
        "icecandidate",
        ({ candidate }) => candidate && step(() => signal(peer, { candidate: candidate.toJSON() }))
      )
      connection.addEventListener("track", ({ track }) => {
        if (!link.tracks.peek().includes(track)) link.tracks.value = [...link.tracks.peek(), track]
      })
      connection.addEventListener("connectionstatechange", () => {
        if (isStopped) return
        link.state.value = connection.connectionState
        if (connection.connectionState === "failed") step(restart)
      })
      connection.createDataChannel("ccall")
      for (const track of local.values()) connection.addTrack(track)
      return connection
    })()

    let tail: Promise<unknown> = made.catch(() => {})
    /**
     * Runs a step with the connection once every step before it is done, unless the connection has stopped. One that
     * fails, as a description another overtook, changes nothing, and negotiation goes on with the next
     */
    const step = (f: (pc: RTCPeerConnection) => unknown) => {
      tail = tail
        .then(async () => {
          const pc = await made
          if (!isStopped) await f(pc)
        })
        .catch(() => {})
    }

    /**
     * Sends the connection's own description, with its MAC. An offer still unanswered after a while is rolled back,
     * which leaves the connection needing negotiation, so it's offered again
     */
    const describe = async (pc: RTCPeerConnection) => {
      const description = pc.localDescription!
      const { type, sdp } = description
      const mac = await sign(await key, { room, from: me, to: peer, sdp })
      if (isStopped) return
      signal(peer, { description: { type: type as Description["type"], sdp }, mac })
      if (type === "offer")
        setTimeout(
          () =>
            step(async pc => {
              if (pc.signalingState === "have-local-offer" && pc.localDescription?.sdp === sdp)
                await pc.setLocalDescription({ type: "rollback" })
            }),
          patience
        )
    }

    /** An offer, unless a negotiation is under way, after which the connection asks again if it still needs one */
    const offer = async (pc: RTCPeerConnection) => {
      if (pc.signalingState !== "stable") return
      await pc.setLocalDescription()
      await describe(pc)
    }

    /** Fresh ICE servers where the browser takes them, and an ICE restart either way */
    const restart = async (pc: RTCPeerConnection) => {
      try {
        pc.setConfiguration({ ...pc.getConfiguration(), iceServers: await iceServers() })
      } catch {}
      pc.restartIce()
    }

    const stop = () => {
      isStopped = true
      pc?.close()
      link.tracks.value = []
      link.state.value = "closed"
    }

    const refuse = () => {
      link.refused.value = UNVERIFIED
      stop()
    }

    /**
     * A description is taken only once its MAC holds; one that doesn't is refused, and the other side told, and a
     * refusal heard is taken as one made here. An offer that collides with this side's own is ignored by the
     * impolite side, and taken by the polite one, which rolls its own back to answer it. A candidate for an offer
     * ignored fails to be added, and that's all
     */
    const hear = async (pc: RTCPeerConnection, heard: Signal) => {
      if ("candidate" in heard) return pc.addIceCandidate(heard.candidate)
      if ("refused" in heard) return refuse()
      const { description, mac } = heard
      if (!(await isSigned(await key, { room, from: peer, to: me, sdp: description.sdp }, mac))) {
        signal(peer, { refused: true })
        return refuse()
      }
      if (!isPolite && description.type === "offer" && pc.signalingState !== "stable") return
      await pc.setRemoteDescription(description)
      if (description.type !== "offer") return
      await pc.setLocalDescription()
      await describe(pc)
    }

    return {
      hear: (heard: Signal) => step(pc => hear(pc, heard)),
      put: (track: MediaStreamTrack) => step(pc => put(pc, track)),
      stop
    }
  }

  return {
    /** Connects to each of these peers not connected yet, but this one, and closes the connection to anyone else */
    peers: (peers: string[]) => {
      if (isClosed) return
      for (const [peer, connection] of connections)
        if (!peers.includes(peer)) {
          connection.stop()
          connections.delete(peer)
        }
      for (const peer of peers)
        if (peer !== me && !connections.has(peer)) connections.set(peer, connect(peer))
    },

    /** Takes in a signal from a peer, if it's one, and from a peer connected to */
    hear: (from: string, data: unknown) => {
      const heard = parseSignal(data)
      if (heard) connections.get(from)?.hear(heard)
    },

    /** Sends a track to everyone, in place of the one of its kind; the one sent already is left for none */
    send: (kind: Kind, track: MediaStreamTrack | undefined) => {
      if (!track || local.get(kind) === track) return
      local.set(kind, track)
      for (const connection of connections.values()) connection.put(track)
    },

    /** A peer's connection as this page shows it, whether or not there's one now */
    link: (peer: string): Link => linkOf(peer),

    close: () => {
      isClosed = true
      for (const connection of connections.values()) connection.stop()
      connections.clear()
    }
  }
}

export type Media = ReturnType<typeof mesh>
