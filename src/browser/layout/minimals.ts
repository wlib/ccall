import type { Container, LayoutParams, Rect, VideoItem, NormItem } from "./types"
import { clamp } from "./utils"
import { computeOcclusionLoss } from "./losses"

// Solve tile width/height for a grid with constant area and constraints.
// Returns {w, h} or null if infeasible.
const solveTileSizeForGrid = (
  availableWidth: number,
  availableHeight: number,
  columns: number,
  rows: number,
  params: LayoutParams
): { w: number; h: number } | null => {
  const { gap } = params

  const maxWidthByContainer = (availableWidth - (columns - 1) * gap) / Math.max(1, columns)
  const maxHeightByContainer = (availableHeight - (rows - 1) * gap) / Math.max(1, rows)

  const widthMax = Math.min(params.minimalMaxWidth, Math.floor(Math.max(0, maxWidthByContainer)))
  const widthMin = params.minimalMinWidth

  const heightMax = Math.min(params.minimalMaxHeight, Math.floor(Math.max(0, maxHeightByContainer)))
  const heightMin = params.minimalMinHeight

  if (widthMax < widthMin || heightMax < heightMin) return null

  const area = params.minimalArea

  // Feasible window for width induced by height constraints
  const lowerByArea = area / Math.max(1, heightMax)
  const upperByArea = area / Math.max(1e-9, heightMin)

  const feasibleWidthLower = Math.max(widthMin, Math.ceil(lowerByArea))
  const feasibleWidthUpper = Math.min(widthMax, Math.floor(upperByArea))

  if (feasibleWidthLower > feasibleWidthUpper) return null

  // Choose width near sqrt(area), then derive height.
  const idealWidth = Math.sqrt(area)
  const w = clamp(feasibleWidthLower, Math.round(idealWidth), feasibleWidthUpper)
  const h = Math.round(area / w)

  if (h < heightMin || h > heightMax) return null

  return { w, h }
}

type Corner = "br" | "tr" | "bl" | "tl"
type MinimalOrientation = "vertical" | "horizontal"

const buildMinimalRectsForGrid = (
  cont: Container,
  corner: Corner,
  orientation: MinimalOrientation,
  items: VideoItem[],
  tile: { w: number; h: number },
  columns: number,
  rows: number,
  params: LayoutParams
): Rect[] => {
  const { W, H } = cont
  const { w, h } = tile
  const margin = params.margin
  const gap = params.gap

  const rects: Rect[] = []
  const count = Math.min(items.length, columns * rows)

  for (let idx = 0; idx < count; idx++) {
    const col = orientation === "vertical" ? Math.floor(idx / rows) : idx % columns
    const row = orientation === "vertical" ? idx % rows : Math.floor(idx / columns)

    let x =
      corner === "br" || corner === "tr"
        ? W - margin - w - col * (w + gap)
        : margin + col * (w + gap)

    let y =
      corner === "br" || corner === "bl"
        ? H - margin - h - row * (h + gap)
        : margin + row * (h + gap)

    x = clamp(margin, x, W - margin - w)
    y = clamp(margin, y, H - margin - h)

    rects.push({ id: items[idx].id, x, y, w, h, z: 2 })
  }
  return rects
}

// Try corners, orientations, and grid shapes. Choose min occlusion.
// If nothing fits all minimal items, this will try fewer items (deterministic).
export const placeMinimalsBest = (
  cont: Container,
  minimals: VideoItem[],
  normalRects: Rect[],
  normalsMeta: Map<string, NormItem>,
  params: LayoutParams
): { rects: Rect[]; occlusionLoss: number } => {
  if (!minimals.length) return { rects: [], occlusionLoss: 0 }

  const margin = params.margin
  const gap = params.gap
  const availableWidth = Math.max(0, cont.W - 2 * margin)
  const availableHeight = Math.max(0, cont.H - 2 * margin)

  const orientationChoices: MinimalOrientation[] =
    params.minimalOrientation === "auto" ? ["vertical", "horizontal"] : [params.minimalOrientation]

  // We will try to place all, else back off count until feasible.
  for (let count = minimals.length; count >= 1; count--) {
    let best: { rects: Rect[]; occlusionLoss: number } | null = null

    for (const corner of params.minimalCornerPreference) {
      for (const orientation of orientationChoices) {
        const tryGrid = (columns: number, rows: number) => {
          const tile = solveTileSizeForGrid(availableWidth, availableHeight, columns, rows, params)
          if (!tile) return

          const rects = buildMinimalRectsForGrid(
            cont,
            corner,
            orientation,
            minimals.slice(0, count),
            tile,
            columns,
            rows,
            params
          )

          const loss = computeOcclusionLoss(
            rects,
            normalRects,
            normalsMeta,
            params.occlusionSizeBias
          )

          if (!best || loss < best.occlusionLoss) {
            best = { rects, occlusionLoss: loss }
          }
        }

        // Enumerate grids deterministically.
        if (orientation === "vertical") {
          for (let columns = 1; columns <= count; columns++) {
            const rows = Math.ceil(count / columns)
            tryGrid(columns, rows)
          }
        } else {
          for (let rows = 1; rows <= count; rows++) {
            const columns = Math.ceil(count / rows)
            tryGrid(columns, rows)
          }
        }
      }
    }

    if (best) return best
  }

  // Nothing fits even one minimal with given constraints.
  return { rects: [], occlusionLoss: 0 }
}
