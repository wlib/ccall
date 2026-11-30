// The room's actor: one Durable Object per room, deciding the room (bruh/propose's `decide`) and holding the sockets of
// everyone connected. Identity is minted here when a socket is accepted and kept in its attachment, so `by` is
// never a client's to say, and what a socket proposes is decided as its peer alone: a page whose socket went
// proposes as a new peer on the next, and nothing it proposed as the old one is decided as the new. What's decided
// is kept as one value of the object's storage, the room and each peer's number, beside what only the actor keeps.
// A peer is present while it has an attached connection: its socket closing is its leaving, and on waking whoever
// the stored room lists without one is dropped. Ringing is the one effect, best effort, to the push subscriptions
// kept privately, which no answer carries

import { DurableObject } from "cloudflare:workers"
import { type Decided, type Decision, decide } from "bruh/propose"
import { send, type Sent } from "send-push"
import { type Command, MOST_PEERS, type RoomPrivate, type RoomState, commanded, parseCommand } from "../common/room.mts"
import type { NotificationData } from "../common/notifications.mts"
import type { Remote } from "../common/api.mts"
import { LIMITS, limiter } from "./limit.mts"
import type { Env } from "./env.mts"

/** What a socket is accepted with: the peer it is, the secret its page proves that with over HTTP, and when */
type Attachment = { peer: string; secret: string; at?: number }

/** Everything the actor keeps: the room as decided, with each peer's number, and what only the actor knows */
type Stored = { decided: Decided<RoomState>; private: RoomPrivate }

/** The most of a peer's commands decided for one message, and the most one may be, as JSON */
const PROPOSALS = { pending: 8, bytes: 2048 }

const OPEN = 1

/**
 * ms a socket may go without its keepalive answered before its peer is taken to be gone: more than two of the page's
 * 20 s pings, as the platform answers them without waking the object and may not notice a dead network for a long time
 */
export const QUIET_MS = 45_000

const attachmentOf = (ws: WebSocket): Attachment | undefined => {
  let attachment: unknown
  try {
    attachment = ws.deserializeAttachment()
  } catch {
    return
  }
  const { peer, secret, at } = Object(attachment) as Partial<Attachment>
  return typeof peer === "string" && typeof secret === "string" ? { peer, secret, at } : undefined
}

const randomText = (bytes: number) =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")

/**
 * Everything of the peers gone left behind: their places, their numbers, their sessions, and which device each was
 * on, the room's version moved on where its state changed
 */
const without = ({ decided, private: kept }: Stored, gone: (peer: string) => boolean): Stored => {
  const peers = Object.entries(decided.state.peers).filter(([peer]) => !gone(peer))
  const isChanged = peers.length !== Object.keys(decided.state.peers).length
  return {
    decided: {
      state: isChanged ? { peers: Object.fromEntries(peers) } : decided.state,
      v: decided.v + Number(isChanged),
      proposers: Object.fromEntries(Object.entries(decided.proposers ?? {}).filter(([peer]) => !gone(peer)))
    },
    private: {
      ...kept,
      sessions: Object.fromEntries(Object.entries(kept.sessions).filter(([, peer]) => !gone(peer))),
      deviceOf: Object.fromEntries(Object.entries(kept.deviceOf).filter(([peer]) => !gone(peer)))
    }
  }
}

export type Authorized = { peer: string } | { refused: string; status: number }

export class Room extends DurableObject<Env> {
  /** The clock the rate limits go by, and what a ring is sent with, which a test replaces */
  now = () => Date.now()
  push: typeof send = send

  #limits = { join: limiter(LIMITS.join), ring: limiter(LIMITS.ring), sfu: limiter(LIMITS.sfu) }

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    // A client's keepalive is answered without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"))
    void ctx.blockConcurrencyWhile(async () => {
      // A socket this actor didn't mint an identity for, as from before it, can't be anyone here
      for (const ws of ctx.getWebSockets()) if (!attachmentOf(ws)) ws.close(1008, "Reconnect")
      // Whoever left while the object was away left without a close it heard
      const present = this.#attached().map(ws => attachmentOf(ws)!.peer)
      this.#change(stored => without(stored, peer => !present.includes(peer)))
    })
  }

  /** What's stored, the private state included, for tests and the proxy's checks */
  read(): Stored {
    return (
      this.ctx.storage.kv.get<Stored>("room") ?? {
        // Versioned from the clock, so a room that starts over is still later than what a page took before
        decided: { state: { peers: {} }, v: this.now() },
        private: { sessions: {}, subscriptions: {}, deviceOf: {} }
      }
    )
  }

  /** What's stored, changed, and kept; where the room's state changed, every socket is told */
  #change(change: (stored: Stored) => Stored) {
    const before = this.read()
    const after = change(before)
    this.ctx.storage.kv.put("room", after)
    if (after.decided.state !== before.decided.state) this.#tell(this.#attached(), after)
    return after
  }

  /** The room as decided, said to sockets: the state alone, as told to everyone */
  #tell(sockets: WebSocket[], { decided: { state, v } }: Stored) {
    for (const ws of sockets) this.#send(ws, { state, v })
  }

  #send(ws: WebSocket, message: unknown) {
    try {
      ws.send(JSON.stringify(message))
    } catch {
      // One closing as this is sent hears nothing, and leaves by its own close
    }
  }

  #attached() {
    return this.ctx.getWebSockets().filter(ws => ws.readyState === OPEN && attachmentOf(ws))
  }

  #isPresent(peer: string) {
    return this.ctx
      .getWebSockets(peer)
      .some(ws => ws.readyState === OPEN && attachmentOf(ws)?.peer === peer)
  }

  //#region Sockets

  async fetch(request: Request) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("A room is joined by WebSocket", { status: 426 })
    const { 0: client, 1: server } = new WebSocketPair()
    await this.accept(server, new URL(request.url).href.replace(/\/sync$/, ""))
    return new Response(null, { status: 101, webSocket: client })
  }

  /**
   * Accepts a socket as a new peer: an id and a secret minted here, kept as its attachment, and told to the page
   * first, before anything else; then the room as decided
   */
  async accept(ws: WebSocket, url?: string) {
    const attachment: Attachment = { peer: crypto.randomUUID(), secret: randomText(24), at: this.now() }
    this.ctx.acceptWebSocket(ws, [attachment.peer])
    ws.serializeAttachment(attachment)
    ws.send(JSON.stringify({ kind: "hello", peer: attachment.peer, secret: attachment.secret }))
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(this.now() + QUIET_MS)
    const stored = url && this.read().private.url !== url
      ? this.#change(stored => ({ ...stored, private: { ...stored.private, url } }))
      : this.read()
    this.#tell([ws], stored)
    return attachment
  }

  /**
   * What a peer proposes, decided as that peer, by the room's rules: a join only while the room has space and joins
   * aren't coming too fast; tracks only in a session the proxy opened for the same peer; a ring only from a peer in
   * the room, and not too often; a subscription only while the room rings fewer than 64 devices. The answer goes back
   * to the socket, and a change of the room to everyone
   */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const attachment = attachmentOf(ws)
    if (!attachment) return ws.close(1008, "Reconnect")
    if (typeof message !== "string" || message === "ping") return
    let sent: unknown
    try {
      sent = JSON.parse(message)
    } catch {
      return
    }
    const { peer } = attachment
    let answer: unknown
    const rings: Extract<Command, { kind: "ring" }>[] = []
    try {
      this.#change(stored => {
        const { sessions, subscriptions } = stored.private
        const deciding = (state: RoomState, proposed: unknown, by: string): Decision<RoomState> => {
          const command = parseCommand(proposed)
          const isIn = Object.hasOwn(state.peers, by)
          const refusal =
            command.kind === "join" && !isIn && Object.keys(state.peers).length >= MOST_PEERS
              ? "The room is full"
              : command.kind === "join" && !isIn && !this.#limits.join.take("room", this.now())
                ? "Too many joins just now, try again in a minute"
                : command.kind === "tracks" && sessions[command.session] !== by
                  ? "That session isn't yours"
                  : (command.kind === "ring" || command.kind === "subscribe") && !isIn
                    ? "Join first"
                    : command.kind === "ring" && !this.#limits.ring.take("room", this.now())
                      ? "The room was rung just now"
                      : command.kind === "subscribe" &&
                          !Object.hasOwn(subscriptions, command.device) &&
                          Object.keys(subscriptions).length >= 64
                        ? "This room rings as many devices as it can"
                        : undefined
          return refusal ? { refused: refusal } : commanded(state, command, by)
        }
        const decision = decide(stored.decided, peer, sent as never, deciding, PROPOSALS)
        answer = decision.answer
        const accepted = decision.accepted.map(parseCommand)
        for (const command of accepted) if (command.kind === "ring") rings.push(command)
        // Subscriptions are kept privately, as they change nothing anyone sees
        return {
          decided: decision.decided,
          private: accepted.reduce((kept, command) => {
            if (command.kind === "subscribe")
              return {
                ...kept,
                subscriptions: { ...kept.subscriptions, [command.device]: command.subscription },
                deviceOf: { ...kept.deviceOf, [peer]: command.device }
              }
            if (command.kind !== "unsubscribe") return kept
            const { [command.device]: _, ...rest } = kept.subscriptions
            return { ...kept, subscriptions: rest }
          }, stored.private)
        }
      })
    } catch {
      // Not what a page sends
      return
    }
    this.#send(ws, answer)
    for (const ring of rings)
      await this.#ring(peer, ring).catch(error =>
        console.warn("A ring failed", error)
      )
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code)
    } catch {}
    this.#left(ws)
  }

  async webSocketError(ws: WebSocket) {
    this.#left(ws)
  }

  /**
   * The actor's own liveness: every socket whose keepalive the platform hasn't answered for QUIET_MS is closed and
   * its peer dropped, and the check comes again while anyone's connected
   */
  async alarm() {
    const now = this.now()
    const quiet = this.#attached().filter(ws => {
      const heard = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? attachmentOf(ws)!.at ?? now
      return now - heard >= QUIET_MS
    })
    for (const ws of quiet) ws.close(1011, "Gone quiet")
    const gone = new Set(quiet.map(ws => attachmentOf(ws)!.peer))
    if (gone.size) this.#change(stored => without(stored, peer => gone.has(peer)))
    if (this.#attached().length) await this.ctx.storage.setAlarm(now + QUIET_MS)
  }

  #left(ws: WebSocket) {
    const attachment = attachmentOf(ws)
    if (attachment) this.#change(stored => without(stored, peer => peer === attachment.peer))
  }

  //#endregion

  //#region Ringing

  /** Pushes a ring to every device subscribed in the room but the ringer's and those of peers in it now */
  async #ring(by: string, { device }: Extract<Command, { kind: "ring" }>) {
    const {
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: subject = "mailto:ring@ccall.app"
    } = this.env
    if (!publicKey || !privateKey) return
    const {
      decided: { state },
      private: kept
    } = this.read()
    const skipped = new Set([device, ...Object.keys(state.peers).map(peer => kept.deviceOf[peer])])
    const ring: NotificationData = {
      title: "ccall",
      body: `${state.peers[by]?.name ?? "Someone"} is calling`,
      url: kept.url ?? "/",
      tag: `ring:${kept.url ?? ""}`
    }
    const results = await Promise.all(
      Object.entries(kept.subscriptions)
        .filter(([device]) => !skipped.has(device))
        .map(async ([device, subscription]): Promise<[string, Sent]> => [
          device,
          await this.push(
            subscription,
            JSON.stringify(ring),
            { publicKey, privateKey, subject },
            { ttl: 60, topic: "ring", urgency: "high" }
          )
        ])
    )
    const gone = results.filter(([, sent]) => sent.kind === "gone").map(([device]) => device)
    if (gone.length)
      this.#change(stored => ({
        ...stored,
        private: {
          ...stored.private,
          subscriptions: Object.fromEntries(
            Object.entries(stored.private.subscriptions).filter(([device]) => !gone.includes(device))
          )
        }
      }))
  }

  //#endregion

  //#region What the Worker's SFU proxy asks

  /**
   * Whether a page's credential is a peer connected now and in the room as decided, within its rate, owning the
   * session named (if one is), and pulling only tracks that peers here publish
   */
  async authorize(
    credential: string,
    session?: string,
    remotes: Remote[] = []
  ): Promise<Authorized> {
    const [peer, secret] = credential.split(":")
    const isPeer =
      !!peer &&
      !!secret &&
      this.ctx
        .getWebSockets(peer)
        .some(ws => ws.readyState === OPEN && attachmentOf(ws)?.secret === secret)
    if (!isPeer) return { refused: "Not connected to this room", status: 401 }
    const {
      decided: { state },
      private: kept
    } = this.read()
    if (!Object.hasOwn(state.peers, peer)) return { refused: "Join first", status: 403 }
    if (!this.#limits.sfu.take(peer, this.now()))
      return { refused: "Too many calls just now", status: 429 }
    if (session === undefined && !remotes.length) return { peer }
    if (session !== undefined && kept.sessions[session] !== peer)
      return { refused: "That session isn't yours", status: 403 }
    const published = Object.values(state.peers)
    if (
      !remotes.every(({ session, name }) =>
        published.some(
          peer => peer.session === session && peer.tracks.some(track => track.name === name)
        )
      )
    )
      return { refused: "No one here publishes that", status: 403 }
    return { peer }
  }

  /** Records a session the proxy opened for a peer, which is then the only one who may use it */
  async opened(peer: string, session: string) {
    if (this.read().private.sessions[session] !== peer)
      this.#change(stored => ({
        ...stored,
        private: { ...stored.private, sessions: { ...stored.private.sessions, [session]: peer } }
      }))
  }

  //#endregion
}
