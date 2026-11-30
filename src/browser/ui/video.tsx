import { r, watch, type Read } from "bruh/reactive"

/**
 * A video of a stream that changes, muted for this device's own, with its audio on the chosen speaker. Properties
 * like `srcObject` and `muted` aren't attributes, so they're set on the element
 */
export const Video = ({
  stream,
  muted = false,
  mirrored = false,
  speaker,
  onaspect
}: {
  stream: Read<MediaStream | undefined>
  muted?: boolean
  mirrored?: boolean
  speaker?: Read<string | undefined>
  onaspect?: (aspect: number) => void
}) => (
  <video
    autoplay
    playsinline
    class={{ mirrored }}
    bruh={{
      ref: video => {
        video.muted = muted
        video.addEventListener("resize", () => {
          if (video.videoWidth && video.videoHeight)
            onaspect?.(video.videoWidth / video.videoHeight)
        })
        watch(() => {
          video.srcObject = stream.value ?? null
        })
        if (speaker)
          watch(() => {
            const id = speaker.value
            if (id !== undefined && "setSinkId" in video)
              void (video as HTMLVideoElement & { setSinkId(id: string): Promise<void> })
                .setSinkId(id)
                .catch(() => {})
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
export const streamOf = (
  tracks: () => (MediaStreamTrack | undefined)[]
): Read<MediaStream | undefined> =>
  r(
    () => {
      const present = tracks().filter(track => track !== undefined)
      return present.length ? new MediaStream(present) : undefined
    },
    { isEqual: isSameStream }
  )
