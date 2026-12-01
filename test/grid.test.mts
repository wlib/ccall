// The grid, which stays pure: for any number of videos of any shapes on any stage, the tiles never overlap, never
// leave the stage, keep their videos' shapes, keep their order, sit centered row by row, and no other way to break
// them into rows could fit bigger ones

import { expect } from "vitest"
import { fc, test } from "@fast-check/vitest"
import { type Tile, arrange, grid } from "../src/browser/grid.mts"

/** How far off a float may be, relative to the stage */
const EPSILON = 1e-6

const aspect = fc.oneof(fc.constantFrom(16 / 9, 4 / 3, 1, 3 / 4, 9 / 16), fc.double({ min: 0.3, max: 3, noNaN: true }))
const aspects = fc.array(aspect, { minLength: 1, maxLength: 8 })
// A stage from a phone on its side to a wide screen, with at most 7 gaps across it, which it always has room for
const stage = fc.record({
  width: fc.integer({ min: 100, max: 3000 }),
  height: fc.integer({ min: 100, max: 3000 })
})
const gap = fc.integer({ min: 0, max: 12 })

const near = (a: number, b: number, scale: number) => Math.abs(a - b) <= EPSILON * Math.max(1, scale)

const overlap = (a: Tile, b: Tile) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

/** Every way to break `n` tiles into rows in order, as each row's count, from the bits of a number: the test's own */
const everyWay = (n: number) =>
  Array.from({ length: 2 ** (n - 1) }, (_, bits) => {
    const rows = [1]
    for (let i = 1; i < n; i++) bits & (1 << (i - 1)) ? rows.push(1) : rows[rows.length - 1]++
    return rows
  })

/** Whether tiles of this height fit the stage in rows of these counts, placed afresh: the test's own geometry */
const fits = (shapes: number[], size: { width: number; height: number }, gap: number, rows: number[], height: number) => {
  if (rows.length * height + (rows.length - 1) * gap > size.height) return false
  let start = 0
  for (const count of rows) {
    const inRow = shapes.slice(start, (start += count))
    if (inRow.reduce((total, shape) => total + shape * height, 0) + (count - 1) * gap > size.width) return false
  }
  return true
}

test.prop([aspects, stage, gap], { numRuns: 1_000 })(
  "every tile is inside the stage, no two overlap, and each keeps its video's aspect",
  (shapes, size, gap) => {
    const { tiles } = grid(shapes, size, gap)
    const scale = Math.max(size.width, size.height)
    expect(tiles).toHaveLength(shapes.length)
    tiles.forEach((tile, i) => {
      expect(tile.height).toBeGreaterThan(0)
      expect(tile.x).toBeGreaterThanOrEqual(-EPSILON * scale)
      expect(tile.y).toBeGreaterThanOrEqual(-EPSILON * scale)
      expect(tile.x + tile.width).toBeLessThanOrEqual(size.width + EPSILON * scale)
      expect(tile.y + tile.height).toBeLessThanOrEqual(size.height + EPSILON * scale)
      expect(near(tile.width / tile.height, shapes[i], 1)).toBe(true)
    })
    for (const a of tiles) for (const b of tiles) if (a !== b) expect(overlap(a, b)).toBeLessThan(EPSILON * scale)
  }
)

test.prop([aspects, stage, gap], { numRuns: 1_000 })(
  "no other way to break the tiles into rows in order fits bigger ones, and its own can't fit any bigger either",
  (shapes, size, gap) => {
    const { tiles, rows } = grid(shapes, size, gap)
    const bigger = tiles[0].height * (1 + 1e-6) + 1e-9
    for (const way of everyWay(shapes.length)) expect(fits(shapes, size, gap, way, bigger)).toBe(false)
    expect(fits(shapes, size, gap, rows, tiles[0].height * (1 - 1e-9))).toBe(true)
  }
)

test.prop([aspects, stage, gap], { numRuns: 1_000 })(
  "tiles keep their order, row by row, all one height, each row centered across the stage, and the rows centered down it",
  (shapes, size, gap) => {
    const { tiles, rows } = grid(shapes, size, gap)
    const scale = Math.max(size.width, size.height)
    expect(rows.reduce((total, count) => total + count, 0)).toBe(shapes.length)
    let start = 0
    rows.forEach((count, row) => {
      const inRow = tiles.slice(start, (start += count))
      // Left to right, a gap apart, on one line, a gap under the row before
      inRow.forEach((tile, i) => {
        expect(tile.height).toBe(tiles[0].height)
        expect(near(tile.y, tiles[0].y + row * (tiles[0].height + gap), scale)).toBe(true)
        if (i) expect(near(tile.x, inRow[i - 1].x + inRow[i - 1].width + gap, scale)).toBe(true)
      })
      const last = inRow.at(-1)!
      expect(near(inRow[0].x, size.width - (last.x + last.width), scale)).toBe(true)
    })
    const bottom = tiles.at(-1)!.y + tiles[0].height
    expect(near(tiles[0].y, size.height - bottom, scale)).toBe(true)
  }
)

test("videos of one shape make the grid a call's usual: one fills a wide stage, four are two by two, and five are three over two", () => {
  const wide = { width: 1600, height: 900 }
  expect(grid([16 / 9], wide, 0).tiles).toEqual([{ x: 0, y: 0, width: 1600, height: 900 }])
  expect(grid(Array(4).fill(16 / 9), wide, 8).rows).toEqual([2, 2])
  expect(grid(Array(5).fill(16 / 9), wide, 8).rows).toEqual([3, 2])
  expect(grid(Array(8).fill(16 / 9), wide, 8).rows).toEqual([3, 3, 2])
  // On a phone held upright, landscape videos stack
  expect(grid(Array(3).fill(16 / 9), { width: 390, height: 700 }, 8).rows).toEqual([1, 1, 1])
  // And portrait ones sit side by side
  expect(grid(Array(2).fill(9 / 16), { width: 390, height: 600 }, 8).rows).toEqual([2])
  // Mixed, portrait ones pair up beside each other rather than each taking a row
  expect(grid([16 / 9, 9 / 16, 9 / 16, 16 / 9], { width: 390, height: 700 }, 8).rows).toEqual([1, 2, 1])
})

test("no videos is no tiles", () => {
  expect(grid([], { width: 800, height: 600 })).toEqual({ rows: [], tiles: [] })
})

test.prop([fc.uniqueArray(fc.string(), { maxLength: 8 }), fc.string()])(
  "everyone is shown once: alone you fill the stage, with one other person you're over it, and from three on everyone's in the grid, you last",
  (others, self) => {
    fc.pre(!others.includes(self))
    const { grid, over } = arrange(others, self)
    expect([...grid, ...(over === undefined ? [] : [over])].sort()).toEqual([...others, self].sort())
    expect(over === self).toBe(others.length === 1)
    if (over === undefined) expect(grid.at(-1)).toBe(self)
  }
)
