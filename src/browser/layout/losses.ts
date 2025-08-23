import type { Rect, NormItem } from "./types"
import { overlapArea } from "./utils"

export const computeCroppingLoss = (
  rects: Rect[],
  meta: Map<string, { aspect: number; priority: number }>
) => {
  let loss = 0
  for (const r of rects) {
    const m = meta.get(r.id)
    if (!m) continue
    const logRenderedRatio = Math.log(Math.max(1e-9, r.w / Math.max(1e-9, r.h)))
    const logSourceRatio = Math.log(Math.max(1e-9, m.aspect))
    const area = r.w * r.h
    loss += m.priority * area * Math.abs(logRenderedRatio - logSourceRatio)
  }
  return loss
}

const occlusionWeight = (item: NormItem, meanShare: number, sizeBias: number) => {
  const bias = 1 + sizeBias * (item.sizeShare / Math.max(1e-9, meanShare) - 1)
  return item.priority * bias
}

export const computeOcclusionLoss = (
  overlays: Rect[],
  normals: Rect[],
  normalsMeta: Map<string, NormItem>,
  occlusionSizeBias: number
) => {
  if (!overlays.length || !normals.length) return 0
  const meanShare =
    normals.reduce((s, r) => s + (normalsMeta.get(r.id)?.sizeShare ?? 0), 0) /
    Math.max(1, normals.length)

  let loss = 0
  for (const n of normals) {
    const item = normalsMeta.get(n.id)
    if (!item) continue
    const weight = occlusionWeight(item, meanShare, occlusionSizeBias)
    for (const p of overlays) {
      loss += weight * overlapArea(p, n)
    }
  }
  return loss
}
