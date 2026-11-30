// The Worker: a new room at /, the page at /c/:room, the room's actor at /c/:room/sync, and the calls the page makes
// under /c/:room/sfu and /c/:room/api. Everything else is a static file

import { context, serve } from "bruh/rpc"
import type { ApiFunctions } from "../common/api.mts"
import { ROOM } from "../common/room.mts"
import { randomId } from "../common/utils/index.mts"
import type { Env } from "./env.mts"
import { type RoomCalls, sfuApi } from "./sfu.mts"

export { Room } from "./room.mts"

type ApiContext = { env: Env; room: RoomCalls; credential: string }

/** How long TURN credentials last, in seconds. Cloudflare's answer doesn't say, so it's what's asked for */
const TURN_TTL = 60 * 60 * 24

export const api = {
  /** STUN and TURN servers, for a peer in the room alone, as TURN credentials are relayed bandwidth */
  iceServers: async () => {
    const { env, room, credential } = context<ApiContext>()
    const authorized = await room.authorize(credential)
    if ("refused" in authorized) throw new Response(authorized.refused, { status: authorized.status })
    const stun = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] }
    if (!env.TURN_KEY_API_TOKEN) return stun
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ ttl: TURN_TTL })
      }
    )
    if (!response.ok) return stun
    const { iceServers } = (await response.json()) as {
      iceServers: { urls: string | string[]; username?: string; credential?: string }[]
    }
    return { iceServers, ttl: TURN_TTL }
  },
  pushKey: async () => {
    const { env } = context<ApiContext>()
    return env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? env.VAPID_PUBLIC_KEY : null
  }
} satisfies ApiFunctions

/** `peer:secret`, as a page's calls bear it */
const credentialOf = (request: Request) =>
  request.headers.get("authorization")?.replace(/^Bearer /, "") ?? ""

/**
 * The page, with the headers its static file has. Assets may redirect a path ending in .html to the one without it,
 * which is followed here rather than sent on, so every room's address answers with the page itself
 */
const page = async (request: Request, env: Env) => {
  let response = await env.ASSETS.fetch(new URL("/src/browser/c.html", request.url))
  const location = response.headers.get("location")
  if (response.status >= 300 && response.status < 400 && location)
    response = await env.ASSETS.fetch(new URL(location, request.url))
  return new Response(response.body, { status: response.status, headers: response.headers })
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const { pathname } = url

    if (request.method === "GET" && (pathname === "/" || pathname === "/new"))
      return Response.redirect(new URL(`/c/${randomId()}`, url).href, 302)

    if (request.method === "GET" && pathname === "/c/") return page(request, env)

    const [, room, rest] = pathname.match(/^\/c\/([^/]+)(\/.*)?$/) ?? []
    if (!room) return env.ASSETS.fetch(request)
    if (!ROOM.test(room)) return new Response("Not a room", { status: 404 })
    const actor = () => env.ROOM.get(env.ROOM.idFromName(room))

    if (rest === undefined || rest === "/")
      return request.method === "GET" ? page(request, env) : new Response(null, { status: 405 })
    if (rest === "/sync") return actor().fetch(request)
    // Each room's own, so a call is always about the room in its path
    const calls = { room: actor() as unknown as RoomCalls, credential: credentialOf(request), env }
    if (rest.startsWith("/sfu/"))
      return serve(sfuApi, { base: `/c/${room}/sfu` })(request, {
        ...calls,
        fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, init)
      })
    if (rest.startsWith("/api/")) return serve(api, { base: `/c/${room}/api` })(request, calls)

    return new Response("Not found", { status: 404 })
  }
} satisfies ExportedHandler<Env>
