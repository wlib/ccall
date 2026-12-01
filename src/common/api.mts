// The server functions the page calls, as the Worker serves them through bruh/rpc. The types are here rather than
// read off the Worker's code, so the page's project never sees the Worker's platform types

/** STUN and TURN servers for a peer connection, and how long their credentials last, if they have any */
export type IceServers = {
  iceServers: { urls: string | string[]; username?: string; credential?: string }[]
  /** Seconds from when they're made */
  ttl?: number
}

export type ApiFunctions = {
  /** STUN and TURN servers for the peer connections */
  iceServers: () => Promise<IceServers>
  /** The VAPID public key a device subscribes with, if ringing is set up */
  pushKey: () => Promise<string | null>
}
