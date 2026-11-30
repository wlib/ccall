import type { Room } from "./room.mts"

/**
 * The Worker's bindings. `TURN_KEY_ID` is a var in wrangler.toml; the rest are secrets, in `.dev.vars` locally and
 * `wrangler secret put` deployed. Without the SFU's two, media calls are refused; without the VAPID three, nothing
 * rings
 */
export type Env = {
  ROOM: DurableObjectNamespace<Room>
  ASSETS: Fetcher
  TURN_KEY_ID: string
  TURN_KEY_API_TOKEN?: string
  /** The Realtime SFU app's id and secret */
  SFU_APP_ID?: string
  SFU_APP_SECRET?: string
  /** The VAPID key pair (base64url: the public key's 65 raw bytes, the private key's 32), and a mailto: or https: subject */
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
}
