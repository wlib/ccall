// The SFU's Connection API behind the Worker, which alone holds the app secret. Each call asks the room's actor
// whether the caller's peer is connected, within its rate, and owns the session it names; a pull, too, whether the
// tracks it asks for are ones peers of the room publish

import { context } from "bruh/rpc"
import type { Description, Negotiated, Remote, SfuFunctions } from "../common/api.mts"
import { parseId } from "../common/room.mts"
import type { Authorized } from "./room.mts"
import type { Env } from "./env.mts"

/** What the proxy asks of the room's actor */
export type RoomCalls = {
  authorize(credential: string, session?: string, remotes?: Remote[]): Promise<Authorized>
  opened(peer: string, session: string): Promise<void>
}

/** What the Worker serves these with, which each reads as it starts */
export type SfuContext = {
  room: RoomCalls
  /** `peer:secret`, as the page was told when its socket was accepted */
  credential: string
  env: Pick<Env, "SFU_APP_ID" | "SFU_APP_SECRET">
  fetch: typeof fetch
}

export const SFU = "https://rtc.live.cloudflare.com/v1"

//#region Parsing what a page sends

/** Answers the call with words the page shows: a 400, for a malformed call, unless another status is given */
const fail = (why: string, status = 400): never => {
  throw new Response(why, { status })
}

const descriptionOf = (x: unknown, type: Description["type"]): Description => {
  const { type: given, sdp } = Object(x) as Partial<Description>
  if (given !== type || typeof sdp !== "string" || sdp.length > 200_000)
    return fail(`An ${type} is { type: "${type}", sdp }`)
  return { type, sdp }
}

const listOf = <T,>(x: unknown, most: number, item: (x: unknown) => T) =>
  Array.isArray(x) && x.length <= most ? x.map(item) : fail(`A list of at most ${most}`)

const midOf = (x: unknown) =>
  typeof x === "string" && /^[\w-]{1,32}$/.test(x) ? x : fail("A mid is a short id")

const sessionOf = (x: unknown) => {
  try {
    return parseId(x, "A session")
  } catch (error) {
    return fail((error as Error).message)
  }
}

//#endregion

/** Whether the actor lets this call through, as the peer it is */
const authorized = async (c: SfuContext, session?: string, remotes?: Remote[]) => {
  const answer = await c.room.authorize(c.credential, session, remotes)
  if ("refused" in answer) return fail(answer.refused, answer.status)
  return answer.peer
}

type Answer = {
  sessionId?: string
  sessionDescription?: Description
  requiresImmediateRenegotiation?: boolean
  tracks?: {
    mid?: string
    trackName?: string
    sessionId?: string
    errorCode?: string
    errorDescription?: string
  }[]
  errorCode?: string
  errorDescription?: string
}

const call = async (
  c: SfuContext,
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown
): Promise<Answer> => {
  const { SFU_APP_ID: app, SFU_APP_SECRET: secret } = c.env
  if (!app || !secret) return fail("Calls aren't set up here", 503)
  const response = await c.fetch(`${SFU}/apps/${app}${path}`, {
    method,
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const answer = (await response.json().catch(() => ({}))) as Answer
  if (!response.ok || answer.errorCode)
    return fail(answer.errorDescription ?? answer.errorCode ?? `The SFU answered ${response.status}`, 502)
  return answer
}

const negotiated = (answer: Answer): Negotiated => ({
  description: answer.sessionDescription,
  renegotiate: answer.requiresImmediateRenegotiation === true,
  tracks: (answer.tracks ?? []).map(track => ({
    mid: track.mid,
    name: track.trackName ?? "",
    session: track.sessionId,
    error: track.errorCode && (track.errorDescription ?? track.errorCode)
  }))
})

export const sfuApi = {
  open: async () => {
    const c = context<SfuContext>()
    const peer = await authorized(c)
    const { sessionId } = await call(c, "POST", "/sessions/new")
    if (!sessionId) return fail("The SFU gave no session", 502)
    await c.room.opened(peer, sessionId)
    return { session: sessionId }
  },

  push: async (session, offer, tracks) => {
    const c = context<SfuContext>()
    const id = sessionOf(session)
    const published = listOf(tracks, 4, track => {
      const { mid, name } = Object(track) as { mid?: unknown; name?: unknown }
      return { location: "local", mid: midOf(mid), trackName: sessionOf(name) }
    })
    const description = descriptionOf(offer, "offer")
    await authorized(c, id)
    return negotiated(
      await call(c, "POST", `/sessions/${id}/tracks/new`, {
        sessionDescription: description,
        tracks: published
      })
    )
  },

  pull: async (session, remotes) => {
    const c = context<SfuContext>()
    const id = sessionOf(session)
    const wanted = listOf(remotes, 32, remote => {
      const { session, name } = Object(remote) as { session?: unknown; name?: unknown }
      return { session: sessionOf(session), name: sessionOf(name) }
    })
    await authorized(c, id, wanted)
    return negotiated(
      await call(c, "POST", `/sessions/${id}/tracks/new`, {
        tracks: wanted.map(({ session, name }) => ({
          location: "remote",
          sessionId: session,
          trackName: name
        }))
      })
    )
  },

  renegotiate: async (session, answer) => {
    const c = context<SfuContext>()
    const id = sessionOf(session)
    const description = descriptionOf(answer, "answer")
    await authorized(c, id)
    await call(c, "PUT", `/sessions/${id}/renegotiate`, { sessionDescription: description })
  },

  close: async (session, mids, offer) => {
    const c = context<SfuContext>()
    const id = sessionOf(session)
    const closed = listOf(mids, 32, mid => ({ mid: midOf(mid) }))
    const description =
      offer === undefined || offer === null ? undefined : descriptionOf(offer, "offer")
    await authorized(c, id)
    return negotiated(
      await call(c, "PUT", `/sessions/${id}/tracks/close`, {
        tracks: closed,
        ...(description ? { sessionDescription: description, force: false } : { force: true })
      })
    )
  }
} satisfies SfuFunctions
