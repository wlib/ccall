import type { Container, LayoutParams, NormItem, Rect } from "./types"
import { clamp, weightedMedian } from "./utils"

// Heuristic row count: sqrt(n * W/H), clamped to [1, n]
const chooseRowCount = (n: number, W: number, H: number) => {
  if (n <= 1) return 1
  const guess = Math.round(Math.sqrt(n * (W / Math.max(1, H))))
  return clamp(1, guess, n)
}

// Greedy partition by balancing
// score_i = sqrt(sizeShare / aspect), largest first.
const partitionIntoRows = (items: NormItem[], k: number) => {
  type Row = { items: NormItem[]; score: number }
  const rows: Row[] = Array.from({ length: k }, () => ({
    items: [],
    score: 0
  }))
  const sorted = items.slice().sort((a, b) => {
    const sa = Math.sqrt(a.sizeShare / a.aspect)
    const sb = Math.sqrt(b.sizeShare / b.aspect)
    return sa === sb ? (a.id < b.id ? -1 : 1) : sb - sa
  })

  for (const it of sorted) {
    let best = 0
    for (let r = 1; r < rows.length; r++) {
      if (rows[r].score < rows[best].score) best = r
    }
    rows[best].items.push(it)
    rows[best].score += Math.sqrt(it.sizeShare / it.aspect)
  }
  return rows.map(r => r.items)
}

// Pack as rows: normals do not overlap and fill the inner area.
export const packRows = (cont: Container, items: NormItem[], params: LayoutParams): Rect[] => {
  const { W, H } = cont
  const margin = params.margin
  const gap = params.gap

  const innerW = Math.max(0, W - 2 * margin)
  const innerH = Math.max(0, H - 2 * margin)

  const rowCount = chooseRowCount(items.length, innerW, innerH)
  const rows = partitionIntoRows(items, rowCount)

  // For each row, choose height by weighted-median in log-space
  const rowAvailableWidth: number[] = []
  const rowTotalShare: number[] = []
  const rowLogWidthOverHeight: number[] = []

  for (const row of rows) {
    const count = row.length
    const availableWidth = Math.max(0, innerW - gap * Math.max(0, count - 1))
    rowAvailableWidth.push(availableWidth)

    const totalShare = row.reduce((s, it) => s + it.sizeShare, 0)
    rowTotalShare.push(totalShare)

    const betas = row.map(it => Math.log(it.sizeShare / totalShare) - Math.log(it.aspect))
    const weights = row.map(it => it.priority)
    const median = weightedMedian(betas, weights)
    rowLogWidthOverHeight.push(-median)
  }

  // Scale rows to fill vertical space exactly
  const usableH = Math.max(0, innerH - gap * Math.max(0, rows.length - 1))
  const sumHeights = rowLogWidthOverHeight.reduce(
    (s, t, r) => s + rowAvailableWidth[r] / Math.exp(t),
    0
  )
  const delta = Math.log(Math.max(1e-9, sumHeights) / Math.max(1e-9, usableH))
  const rowHeights = rowLogWidthOverHeight.map((t, r) => rowAvailableWidth[r] / Math.exp(t + delta))

  // Emit rectangles in reading order; z = 1 (below minimal overlays)
  const rects: Rect[] = []
  let y = margin
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    const h = rowHeights[r]
    const totalShare = rowTotalShare[r]
    const availableWidth = rowAvailableWidth[r]

    let x = margin
    for (const it of row) {
      const w = (availableWidth * it.sizeShare) / totalShare
      rects.push({ id: it.id, x, y, w, h, z: 1 })
      x += w + gap
    }
    y += h + gap
  }

  return rects
}

// Columns: transpose, re-use rows, transpose back.
export const packCols = (cont: Container, items: NormItem[], params: LayoutParams): Rect[] => {
  const transposedContainer: Container = { W: cont.H, H: cont.W }
  const transposedItems = items.map<NormItem>(it => ({
    id: it.id,
    aspect: 1 / it.aspect,
    sizeShare: it.sizeShare,
    priority: it.priority
  }))
  const transposedRects = packRows(transposedContainer, transposedItems, params)
  return transposedRects.map(r => ({
    id: r.id,
    x: r.y,
    y: r.x,
    w: r.h,
    h: r.w,
    z: r.z
  }))
}
