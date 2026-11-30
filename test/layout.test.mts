// The layout, which stays pure: every tile placed inside the stage, and tiles of one layer never overlapping

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { layoutVideos } from "../src/browser/layout/layout.ts"
import type { Rect, VideoItem } from "../src/browser/layout/types.ts"

const EPSILON = 1e-6

const item = (id: number) =>
  fc.record({
    id: fc.constant(`v${id}`),
    aspect: fc.double({ min: 0.3, max: 3, noNaN: true }),
    level: fc.constantFrom("minimal", "normal", "important", "maximal")
  }) as fc.Arbitrary<VideoItem>

const items = fc
  .integer({ min: 0, max: 9 })
  .chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => item(i))))

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))

test.prop(
  [fc.integer({ min: 200, max: 3000 }), fc.integer({ min: 200, max: 3000 }), items],
  { numRuns: 500 }
)(
  "every tile is inside the stage, no two tiles of one layer overlap, and each tile appears at most once",
  (W, H, videos) => {
    const { rects } = layoutVideos({ W, H }, videos)
    expect(new Set(rects.map(({ id }) => id)).size).toBe(rects.length)
    for (const rect of rects) {
      expect(rect.w).toBeGreaterThan(0)
      expect(rect.h).toBeGreaterThan(0)
      expect(rect.x).toBeGreaterThanOrEqual(-EPSILON)
      expect(rect.y).toBeGreaterThanOrEqual(-EPSILON)
      expect(rect.x + rect.w).toBeLessThanOrEqual(W + EPSILON)
      expect(rect.y + rect.h).toBeLessThanOrEqual(H + EPSILON)
    }
    for (const a of rects)
      for (const b of rects)
        if (a !== b && a.z === b.z) expect(overlap(a, b)).toBeLessThan(1e-3)
  }
)

test.prop(
  [fc.integer({ min: 200, max: 3000 }), fc.integer({ min: 200, max: 3000 }), items],
  { numRuns: 300 }
)("every normal or important tile is placed when nothing is maximal", (W, H, videos) => {
  const shown = videos.map(video =>
    video.level === "maximal" ? { ...video, level: "normal" as const } : video
  )
  const { rects } = layoutVideos({ W, H }, shown)
  for (const { id } of shown.filter(({ level }) => level !== "minimal"))
    expect(rects.some(rect => rect.id === id)).toBe(true)
})
