import type { Container, VideoItem, LayoutParams, Rect, Level } from "./types"
import { DefaultParams, layoutVideos } from "./layout"

type StreamEntry = {
  stream: MediaStream
  videoEl: HTMLVideoElement
  item: VideoItem
  aspectObserver: ResizeObserver
}

export class VideoLayoutManager {
  #container: HTMLDivElement
  #streams: Map<string, StreamEntry> = new Map()
  #params: LayoutParams
  #resizeObserver: ResizeObserver

  constructor(userParams?: Partial<LayoutParams>) {
    this.#params = { ...DefaultParams, ...userParams }

    this.#container = document.createElement("div")
    this.#container.style.setProperty("position", "relative")
    this.#container.style.setProperty("width", "100%")
    this.#container.style.setProperty("height", "100%")
    this.#container.style.setProperty("overflow", "hidden")

    this.#resizeObserver = new ResizeObserver(() => this.relayout())
    this.#resizeObserver.observe(this.#container)
  }

  get container() {
    return this.#container
  }

  addStream(
    stream: MediaStream,
    options: {
      isSelf?: boolean
      level?: Level
      muted?: boolean
    } = {}
  ) {
    const level: Level = (options.level ?? options.isSelf) ? "minimal" : "normal"
    const muted = options.muted ?? options.isSelf ?? false

    const id = stream.id
    if (this.#streams.has(id)) {
      this.updateLevel(id, level)
      return
    }

    const videoEl = document.createElement("video")
    videoEl.srcObject = stream
    videoEl.autoplay = true
    videoEl.playsInline = true
    videoEl.muted = muted
    videoEl.style.setProperty("display", "block")
    videoEl.style.setProperty("position", "absolute")
    videoEl.style.setProperty("object-fit", "cover")
    if (options.isSelf) videoEl.classList.add("self")
    videoEl.dataset.streamId = id

    const item: VideoItem = {
      id,
      aspect: 16 / 9, // default until metadata loads
      level
    }

    // Observe intrinsic size changes
    const aspectObserver = new ResizeObserver(() => {
      if (videoEl.videoWidth && videoEl.videoHeight) {
        item.aspect = videoEl.videoWidth / videoEl.videoHeight
        this.relayout()
      }
    })
    aspectObserver.observe(videoEl)

    stream.addEventListener("inactive", () => this.removeStream(id))

    videoEl.addEventListener("click", () => this.cycleLevel(id))

    this.#container.append(videoEl)
    this.#streams.set(id, { stream, videoEl, item, aspectObserver })

    this.relayout()
  }

  removeStream(id: string) {
    const entry = this.#streams.get(id)
    if (!entry) return

    entry.aspectObserver.disconnect()
    entry.videoEl.remove()
    this.#streams.delete(id)
    this.relayout()
  }

  updateLevel(id: string, level: Level) {
    const entry = this.#streams.get(id)
    if (!entry) return

    entry.item.level = level
    this.relayout()
  }

  cycleLevel(id: string) {
    const entry = this.#streams.get(id)
    if (!entry) return

    const order: Level[] = ["minimal", "normal", "important", "maximal"]
    const current = entry.item.level
    const idx = order.indexOf(current)
    const next = order[(idx + 1) % order.length]

    // If setting maximal, demote others to minimal
    if (next === "maximal") {
      for (const e of this.#streams.values()) {
        if (e.item.id !== id) e.item.level = "minimal"
      }
    }

    entry.item.level = next
    this.relayout()
  }

  relayout() {
    const rect = this.#container.getBoundingClientRect()
    const container: Container = { W: rect.width, H: rect.height }
    const items: VideoItem[] = Array.from(this.#streams.values()).map(e => e.item)

    const result = layoutVideos(container, items, this.#params)

    const rectMap = new Map<string, Rect>()
    for (const r of result.rects) rectMap.set(r.id, r)

    for (const { videoEl, item } of this.#streams.values()) {
      const r = rectMap.get(item.id)
      if (!r) {
        videoEl.hidden = true
        continue
      }

      videoEl.hidden = false
      videoEl.style.setProperty("left", `${r.x}px`)
      videoEl.style.setProperty("top", `${r.y}px`)
      videoEl.style.setProperty("width", `${r.w}px`)
      videoEl.style.setProperty("height", `${r.h}px`)
      videoEl.style.setProperty("z-index", `${r.z}`)
    }
  }

  setStreams(self: MediaStream, others: ReadonlyArray<MediaStream>) {
    const ids = new Set([self.id, ...others.map(s => s.id)])

    // Remove missing
    for (const id of Array.from(this.#streams.keys())) {
      if (!ids.has(id)) this.removeStream(id)
    }

    // Add new
    if (!this.#streams.has(self.id)) this.addStream(self, { isSelf: true })
    for (const s of others) {
      if (!this.#streams.has(s.id)) this.addStream(s)
    }
  }

  destroy() {
    this.#resizeObserver.disconnect()
    for (const { aspectObserver, videoEl } of this.#streams.values()) {
      aspectObserver.disconnect()
      videoEl.remove()
    }
    this.#streams.clear()
    this.#container.remove()
  }
}
