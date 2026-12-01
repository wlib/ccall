// Each other person's connection, as their tile shows it: connecting until it first connects, connected, then
// reconnecting whenever it drops until it's back, not verified once a description's MAC fails, and gone once it's
// closed. It's a pure transition of the connection's states, so "reconnecting" remembers that it connected before,
// and a refusal stays one: the connection closes after it, and it's still not verified, until a new connection to the
// same peer starts over

export type PeerStatus = "connecting" | "connected" | "reconnecting" | "not verified" | "gone"

export type PeerEvent =
  /** A new connection to the peer */
  | { kind: "connect" }
  /** The RTCPeerConnection's connectionState changed */
  | { kind: "state"; state: RTCPeerConnectionState }
  /** A description's MAC failed, here or there */
  | { kind: "refused" }

export const stepPeer = (status: PeerStatus, event: PeerEvent): PeerStatus => {
  if (event.kind === "connect") return "connecting"
  if (status === "not verified" || status === "gone") return status
  if (event.kind === "refused") return "not verified"
  switch (event.state) {
    case "connected":
      return "connected"
    case "closed":
      return "gone"
    // Checking again, as an ICE restart does, or lost, which a restart follows
    default:
      return status === "connecting" ? "connecting" : "reconnecting"
  }
}

/** What a tile says of a connection, if anything */
export const peerNote = (status: PeerStatus) =>
  ({
    connecting: "Connecting…",
    connected: undefined,
    reconnecting: "Reconnecting…",
    "not verified": "Couldn't connect securely",
    gone: undefined
  })[status]

/** What to do about a connection that isn't verified, in words for anyone, under its badge */
export const UNVERIFIED = "Ask them to open the same link you have."
