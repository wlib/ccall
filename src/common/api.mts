// The server functions the page calls, as the Worker serves them through bruh/rpc. The types are here rather than
// read off the Worker's code, so the page's project never sees the Worker's platform types

export type Description = { type: "offer" | "answer"; sdp: string }

/** A remote track to pull: by the session it's published in and its name there */
export type Remote = { session: string; name: string }

/** What the SFU answers a push, a pull or a close with, as far as the page uses it */
export type Negotiated = {
  /** The SFU's answer to a push or a close, or its offer for a pull */
  description?: Description
  /** Whether the description is an offer the page must answer before anything else changes */
  renegotiate: boolean
  /** Each track by its mid, and whether it failed */
  tracks: { mid?: string; name: string; session?: string; error?: string }[]
}

/**
 * The SFU's Connection API behind the Worker, which holds the app secret and asks the actor whether the caller's
 * peer owns the session named
 */
export type SfuFunctions = {
  /** A new session for the caller's peer */
  open: () => Promise<{ session: string }>
  /** Publishes local tracks: the page's offer, and each transceiver's mid with the name to publish it under */
  push: (session: string, offer: Description, tracks: { mid: string; name: string }[]) => Promise<Negotiated>
  /** Subscribes to remote tracks that peers of the room publish; the SFU offers */
  pull: (session: string, remotes: Remote[]) => Promise<Negotiated>
  /** The page's answer to an offer of the SFU's */
  renegotiate: (session: string, answer: Description) => Promise<void>
  /** Stops tracks by mid, with the page's offer for the change, or forced without one */
  close: (session: string, mids: string[], offer?: Description) => Promise<Negotiated>
}

/** STUN and TURN servers for a peer connection, and how long their credentials last, if they have any */
export type IceServers = {
  iceServers: { urls: string | string[]; username?: string; credential?: string }[]
  /** Seconds from when they're made */
  ttl?: number
}

export type ApiFunctions = {
  /** STUN and TURN servers for the peer connection */
  iceServers: () => Promise<IceServers>
  /** The VAPID public key a device subscribes with, if ringing is set up */
  pushKey: () => Promise<string | null>
}

