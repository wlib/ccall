// Recording this device's camera and microphone with MediaRecorder, with a clock sampled while it lasts. A recording
// stops with the current scope, and its file is still made

import { own, r, type Read } from "bruh/reactive"
import { every, sampled } from "bruh/time"

export const recorder = (tracks: () => MediaStreamTrack[]) => {
  const state = r<RecordingState>("inactive")
  const url = r<string>()
  let recorder: MediaRecorder | undefined
  let chunks: Blob[] = []
  let started = 0

  /** Seconds recorded so far, sampled while the current scope lasts */
  const seconds = sampled(
    () => (state.peek() === "recording" ? Math.floor((Date.now() - started) / 1000) : 0),
    every(250)
  )

  const stop = () => void (recorder?.state === "recording" && recorder.stop())
  own(stop)

  return {
    state: state as Read<RecordingState>,
    seconds,
    /** The last recording, to save */
    url: url as Read<string | undefined>,
    isSupported: "MediaRecorder" in globalThis,
    start: () => {
      if (recorder?.state === "recording") return
      chunks = []
      const made = (recorder = new MediaRecorder(new MediaStream(tracks())))
      made.addEventListener("dataavailable", ({ data }) => data.size && chunks.push(data))
      made.addEventListener("stop", () => {
        if (url.peek()) URL.revokeObjectURL(url.peek()!)
        url.value = URL.createObjectURL(
          new Blob(chunks, { type: chunks[0]?.type ?? made.mimeType })
        )
        state.value = "inactive"
      })
      made.start(1_000)
      started = Date.now()
      state.value = "recording"
    },
    stop
  }
}
