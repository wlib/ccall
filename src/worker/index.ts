import { routePartykitRequest } from "partyserver"
import { randomId } from "../common/utils"
import type { Room } from "./room"

export { Room } from "./room"

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (request.method === "GET" && url.pathname === "/") {
      const loc = new URL(`/c/${randomId()}`, url).toString()
      return Response.redirect(loc, 302)
    }

    if (request.method === "GET" && url.pathname.startsWith("/c/")) {
      const res = await env.ASSETS.fetch(new URL("/src/browser/c.html", url))
      return new Response(res.body, {
        headers: {
          "Content-Type": "text/html"
        }
      })
    }

    if (request.method === "GET" && url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/get-ice") {
        const response = await fetch(
          `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({ ttl: 60 * 60 * 24 })
          }
        )
        const data: {
          iceServers: {
            urls: string | string[]
            username?: string
            credential?: string
          }[]
        } = await response.json()
        return new Response(JSON.stringify(data.iceServers), {
          headers: {
            "Content-Type": "application/json"
          }
        })
      }
    }

    if (url.pathname.startsWith("/parties/room/")) {
      const res = await routePartykitRequest<Env, Room>(request, env as any)
      if (res) return res
    }

    return env.ASSETS.fetch(request)
  }
} satisfies ExportedHandler<Env>
