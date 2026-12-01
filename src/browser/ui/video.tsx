import { own, r, watch, type Read } from "bruh/reactive"

// The videos: a stream's, which follows it as it changes, and says its aspect as it's known

/**
 * A video of a stream that changes, muted for this device's own, with its audio on the chosen speaker. Properties
 * like `srcObject` and `muted` aren't attributes, so they're set on the element; `muted` and `playsinline` are
 * attributes too, as iOS Safari reads them to let a video play by itself, inline. A video with sound that the browser
 * won't play until someone taps the page says so with `onblocked`
 */
export const Video = ({
  stream,
  muted = false,
  mirrored = false,
  speaker,
  hidden,
  onaspect,
  onblocked
}: {
  stream: Read<MediaStream | undefined>
  muted?: boolean
  mirrored?: boolean
  speaker?: Read<string | undefined>
  hidden?: Read<boolean>
  onaspect?: (aspect: number) => void
  onblocked?: () => void
}) => (
  <video
    autoplay
    playsinline
    muted={muted}
    class={{ mirrored }}
    hidden={hidden}
    bruh={{
      ref: video => {
        video.muted = muted
        video.addEventListener("resize", () => {
          if (video.videoWidth && video.videoHeight) onaspect?.(video.videoWidth / video.videoHeight)
        })
        const play = () =>
          video.play().catch(error => (error as DOMException).name === "NotAllowedError" && onblocked?.())
        watch(() => {
          video.srcObject = stream.value ?? null
          if (stream.value && !muted) void play()
        })
        // Paused while the page was away, as iOS pauses a page's videos for a call or the lock screen, and autoplay
        // never plays one again, it plays once the page is seen again
        const resume = () => {
          if (document.visibilityState === "visible" && video.paused && video.srcObject) void play()
        }
        document.addEventListener("visibilitychange", resume)
        own(() => document.removeEventListener("visibilitychange", resume))
        if (speaker)
          watch(() => {
            const id = speaker.value
            if (id !== undefined && "setSinkId" in video)
              void (video as HTMLVideoElement & { setSinkId(id: string): Promise<void> }).setSinkId(id).catch(() => {})
          })
      }
    }}
  />
)

const isSameStream = (a: MediaStream | undefined, b: MediaStream | undefined) =>
  a
    ?.getTracks()
    .map(({ id }) => id)
    .join() ===
  b
    ?.getTracks()
    .map(({ id }) => id)
    .join()

/** A stream of whichever of the tracks there are, the same stream while they're the same */
export const streamOf = (tracks: () => (MediaStreamTrack | undefined)[]): Read<MediaStream | undefined> =>
  r(
    () => {
      const present = tracks().filter(track => track !== undefined)
      return present.length ? new MediaStream(present) : undefined
    },
    { isEqual: isSameStream }
  )
