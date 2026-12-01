// The stage's grid: tiles in rows, all of one height, each as wide as its video's aspect makes it, so nothing is
// cropped or stretched. Tiles keep their order, filling rows left to right, so a video changing shape never moves
// anyone ahead of anyone else. Of every way to break them into rows in that order, the one that makes the tiles
// tallest is chosen: each row fits the stage's width, and the rows its height. As every tile is that tall, no other
// choice could make any tile bigger. Where several are as tall, the one whose widest row is narrowest, then the one
// with its fuller rows first, is chosen, so a grid of one shape is a call's usual: two by two, three over two. Every
// row is centered, as are the rows together. It's a pure function of the aspects, the stage's size, and the gap, so
// CSS places what it gives, and animates between one layout and the next. A call has at most 8 people (MOST_PEERS),
// so trying every way, 2 ** (n - 1) of them, is at most 128

export type Size = { width: number; height: number }

export type Tile = { x: number; y: number; width: number; height: number }

/** How many tiles each row has, in order, and where each tile is */
export type Grid = { rows: number[]; tiles: Tile[] }

/** Every way to break `n` tiles into rows in order, as each row's count, fuller first rows first */
export const breaks = (n: number): number[][] =>
  n === 0 ? [[]] : Array.from({ length: n }, (_, i) => n - i).flatMap(first => breaks(n - first).map(rest => [first, ...rest]))

const sum = (numbers: number[]) => numbers.reduce((total, n) => total + n, 0)

/** The aspects in rows of these counts */
const rowsOf = (aspects: number[], rows: number[]) => {
  let start = 0
  return rows.map(count => aspects.slice(start, (start += count)))
}

/** The tallest the tiles can be in these rows: as tall as lets each row fit the stage's width, and the rows its height */
export const heightIn = (aspects: number[], rows: number[], stage: Size, gap: number) =>
  Math.max(
    0,
    Math.min(
      (stage.height - (rows.length - 1) * gap) / rows.length,
      ...rowsOf(aspects, rows).map(row => (stage.width - (row.length - 1) * gap) / sum(row))
    )
  )

/** Near enough to equal, for sums that differ by their order */
const isNear = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))

/** The grid for videos of these aspects (width over height) on a stage, with `gap` between tiles */
export const grid = (aspects: number[], stage: Size, gap = 8): Grid => {
  let best: { rows: number[]; height: number; widest: number } | undefined
  for (const rows of aspects.length ? breaks(aspects.length) : []) {
    const height = heightIn(aspects, rows, stage, gap)
    const widest = Math.max(...rowsOf(aspects, rows).map(row => sum(row) * height + (row.length - 1) * gap))
    if (
      !best ||
      (isNear(height, best.height) ? !isNear(widest, best.widest) && widest < best.widest : height > best.height)
    )
      best = { rows, height, widest }
  }
  if (!best) return { rows: [], tiles: [] }
  const { rows, height } = best
  const top = (stage.height - rows.length * height - (rows.length - 1) * gap) / 2
  const tiles = rowsOf(aspects, rows).flatMap((row, i) => {
    let x = (stage.width - sum(row) * height - (row.length - 1) * gap) / 2
    return row.map(aspect => {
      const tile = { x, y: top + i * (height + gap), width: aspect * height, height }
      x += tile.width + gap
      return tile
    })
  })
  return { rows, tiles }
}

/**
 * Who's in the grid, and who's over it: alone, you fill the stage; with one other person, they do, and you're a
 * small tile in the stage's corner, over theirs only where theirs reaches it, as their face matters more to you than
 * yours; from three on, everyone's in the grid, you last, as a corner of anyone's tile is too much to cover, and a grid of three costs each little
 */
export const arrange = <T,>(others: T[], self: T): { grid: T[]; over?: T } =>
  others.length === 1 ? { grid: others, over: self } : { grid: [...others, self] }
