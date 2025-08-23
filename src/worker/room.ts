import { Server, type Connection, type ConnectionContext, type WSMessage } from "partyserver"
import type { ClientMessage, ServerMessage } from "../common/messages"

const send = (connection: Connection, message: ServerMessage) => {
  connection.send(JSON.stringify(message))
}

const broadcast = (room: Room, message: ServerMessage, exclude?: Connection) => {
  const without = exclude ? [exclude.id] : []
  room.broadcast(JSON.stringify(message), without)
}

export class Room extends Server<Env> {
  static options = {
    hibernate: true
  }

  async onConnect(connection: Connection, ctx: ConnectionContext) {
    const id = connection.id
    const peers = [...this.getConnections()].map(peer => peer.id)

    send(connection, { type: "welcome", id, peers })
    broadcast(this, { type: "peer-join", id }, connection)
  }

  async onMessage(connection: Connection, message: WSMessage) {
    let parsed: ClientMessage
    try {
      parsed = JSON.parse(message as string)
    } catch {
      return
    }

    if (parsed.type === "sdp") {
      const to = this.getConnection(parsed.to)
      if (!to || !parsed.description) return

      send(to, { type: "sdp", from: connection.id, description: parsed.description })
      return
    }

    if (parsed.type === "ice") {
      const to = this.getConnection(parsed.to)
      if (!to || !parsed.candidate) return

      send(to, { type: "ice", from: connection.id, candidate: parsed.candidate })
      return
    }
  }

  async onClose(connection: Connection, code: number, reason: string, wasClean: boolean) {
    broadcast(this, { type: "peer-leave", id: connection.id }, connection)
  }
}
