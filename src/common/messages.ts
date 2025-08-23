export type ServerMessage =
  | {
      type: "welcome"
      id: string
      peers: string[]
    }
  | {
      type: "peer-join"
      id: string
    }
  | {
      type: "peer-leave"
      id: string
    }
  | {
      type: "sdp"
      from: string
      description: RTCSessionDescriptionInit
    }
  | {
      type: "ice"
      from: string
      candidate: RTCIceCandidateInit
    }

export type ClientMessage =
  | {
      type: "sdp"
      to: string
      description: RTCSessionDescriptionInit
    }
  | {
      type: "ice"
      to: string
      candidate: RTCIceCandidateInit
    }
  | {
      type: "ping"
    }
