/** Bytes as base64url, unpadded */
export const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")

/** base64url's bytes, which throws where it isn't base64url */
export const bytesOf = (text: string) => {
  if (!/^[\w-]*$/.test(text)) throw new TypeError("Not base64url")
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0))
}

/** Random bytes as base64url */
export const randomText = (bytes: number) => base64url(crypto.getRandomValues(new Uint8Array(bytes)))

/** A new room's id: 128 random bits as base64url, so a room is found only by its link */
export const randomId = () => randomText(16)
