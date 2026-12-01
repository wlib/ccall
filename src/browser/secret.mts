// The room's secret, which keeps the server out of the call. It's 256 random bits in the link's fragment, which a
// browser never sends, so only those given the link have it. Each pair of peers' media is encrypted by DTLS-SRTP
// already, but the certificates DTLS checks are named by the `a=fingerprint` lines of the descriptions the room
// relays, which a server could swap for its own to sit in the middle. So each description goes with a MAC, under a
// key derived from the secret, over its fingerprints, who it's from and to, and the room: a server without the
// secret can't make one for a fingerprint of its own. A device keeps the secret of each room it joins, by the room's
// id, to be opened again without the fragment, as a ring opens the room's plain address

import { base64url, bytesOf, randomText } from "../common/utils/index.mts"

/** A secret is 32 bytes of base64url */
const SECRET = /^[\w-]{43}$/

/** What a MAC is over, and which version of it, so a MAC of one can never be taken for another's */
const LABEL = "ccall/fingerprints/1"

const encoder = new TextEncoder()

/** A new room's secret: 256 random bits */
export const newSecret = () => randomText(32)

/** The secret in a link's fragment (with or without its #), or undefined where there's none */
export const secretOf = (fragment: string) => {
  const secret = fragment.replace(/^#/, "")
  return SECRET.test(secret) ? secret : undefined
}

const keptAs = (room: string) => `ccall-secret:${room}`

/** The secret this device kept for a room when it joined it, if it did and storage works */
export const keptSecret = (room: string) => {
  try {
    return secretOf(localStorage.getItem(keptAs(room)) ?? "")
  } catch {
    return undefined
  }
}

/** Which room this device was last in */
const LAST = "ccall-last-room"

/** Keeps a room's secret on this device, where storage works, as the room it was last in */
export const keepSecret = (room: string, secret: string) => {
  try {
    localStorage.setItem(keptAs(room), secret)
    localStorage.setItem(LAST, room)
  } catch {}
}

/** The room this device was last in, while it keeps that room's secret, as the installed app opens it again */
export const lastRoom = () => {
  try {
    const room = localStorage.getItem(LAST) ?? undefined
    return room && keptSecret(room) ? room : undefined
  } catch {
    return undefined
  }
}

/**
 * Every line of a description that mentions a fingerprint, as written and in order: the `a=fingerprint` lines,
 * session-level and per media section, and anything else that might pass for one, so nothing a browser could take a
 * certificate from is left out of the MAC
 */
export const fingerprintsOf = (sdp: string) => sdp.split(/\r\n|\r|\n/).filter(line => /fingerprint/i.test(line))

/** The key MACs are made with, from a room's secret: HMAC-SHA-256, derived by HKDF-SHA-256 */
export const keyOf = async (secret: string) =>
  crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(LABEL) },
    await crypto.subtle.importKey("raw", bytesOf(secret), "HKDF", false, ["deriveKey"]),
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"]
  )

/** A description as a MAC is over it: its fingerprints, the room, and the peers it's from and to */
export type Described = { room: string; from: string; to: string; sdp: string }

const messageOf = ({ room, from, to, sdp }: Described) =>
  encoder.encode(JSON.stringify([LABEL, room, from, to, ...fingerprintsOf(sdp)]))

/** A description's MAC, as base64url */
export const sign = async (key: CryptoKey, described: Described) =>
  base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, messageOf(described))))

/**
 * Whether `mac` is the description's, by the same room's key: false, too, for one with no fingerprint at all, or a
 * MAC that isn't base64url
 */
export const isSigned = async (key: CryptoKey, described: Described, mac: string) => {
  if (!fingerprintsOf(described.sdp).length) return false
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = bytesOf(mac)
  } catch {
    return false
  }
  return crypto.subtle.verify("HMAC", key, bytes, messageOf(described))
}
