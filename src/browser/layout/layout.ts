import type { Container, LayoutParams, LayoutResult, VideoItem, NormItem, Rect } from "./types"
import { packRows, packCols } from "./strips"
import { computeCroppingLoss } from "./losses"
import { placeMinimalsBest } from "./minimals"

export const DefaultParams: LayoutParams = {
  margin: 8,
  gap: 8,

  // Minimal overlay: constant area (e.g., 160x90 => 14400)
  minimalArea: 160 * 90,
  minimalMinWidth: 96,
  minimalMaxWidth: 320,
  minimalMinHeight: 72,
  minimalMaxHeight: 240,
  minimalCornerPreference: ["br", "tr", "bl", "tl"],
  minimalOrientation: "auto",

  importantMultiplier: 1.5,

  croppingWeightMinimal: 0.25,
  croppingWeightNormal: 1.0,
  croppingWeightImportant: 1.35,
  croppingWeightMaximal: 3.0,

  occlusionSizeBias: 0.5
}

const toNormItem = (v: VideoItem, params: LayoutParams): NormItem | null => {
  if (v.level !== "normal" && v.level !== "important") return null

  const sizeShare = v.level === "important" ? params.importantMultiplier : 1

  const priority =
    v.priorityWeight ??
    (v.level === "important" ? params.croppingWeightImportant : params.croppingWeightNormal)

  const item: NormItem = {
    id: v.id,
    aspect: v.aspect,
    sizeShare,
    priority
  }
  return item
}

export const layoutVideos = (
  cont: Container,
  videos: VideoItem[],
  userParams?: Partial<LayoutParams>
): LayoutResult => {
  const params: LayoutParams = { ...DefaultParams, ...userParams }

  // Enforce single maximal: keep first, demote others to minimal.
  const maximals = videos.filter(v => v.level === "maximal")
  const maximal = maximals.length ? maximals[0] : undefined

  const minimals: VideoItem[] = []
  const normalsInput: VideoItem[] = []

  for (const v of videos) {
    if (maximal && v.id !== maximal.id) {
      minimals.push({ ...v, level: "minimal" })
    } else if (v.level === "minimal") {
      minimals.push(v)
    } else if (v.level === "normal" || v.level === "important") {
      normalsInput.push(v)
    }
  }

  // Maximal case: fill container; others are minimal overlays.
  if (maximal) {
    const rects: Rect[] = [{ id: maximal.id, x: 0, y: 0, w: cont.W, h: cont.H, z: 0 }]

    const placedMinimals = placeMinimalsBest(cont, minimals, [], new Map(), params)
    rects.push(...placedMinimals.rects)

    // Cropping of maximal for diagnostics
    const logContainerRatio = Math.log(Math.max(1e-9, cont.W / Math.max(1e-9, cont.H)))
    const logAspect = Math.log(Math.max(1e-9, maximal.aspect))
    const cropWeight = maximal.priorityWeight ?? params.croppingWeightMaximal
    const croppingLoss = cropWeight * cont.W * cont.H * Math.abs(logContainerRatio - logAspect)

    return {
      rects,
      orientation: "maximal",
      croppingLoss,
      occlusionLoss: 0
    }
  }

  // Build normal meta
  const normals: NormItem[] = normalsInput
    .map(v => toNormItem(v, params))
    .filter((x): x is NormItem => !!x)

  if (!normals.length) {
    const placed = placeMinimalsBest(cont, minimals, [], new Map(), params)
    return {
      rects: placed.rects,
      orientation: "rows",
      croppingLoss: 0,
      occlusionLoss: 0
    }
  }

  // Pack rows vs columns
  const rectsRows = packRows(cont, normals, params)
  const rectsCols = packCols(cont, normals, params)

  const cropMetaRows = new Map<string, { aspect: number; priority: number }>()
  const cropMetaCols = new Map<string, { aspect: number; priority: number }>()
  for (const n of normals) {
    cropMetaRows.set(n.id, { aspect: n.aspect, priority: n.priority })
    cropMetaCols.set(n.id, { aspect: n.aspect, priority: n.priority })
  }

  const croppingLossRows = computeCroppingLoss(rectsRows, cropMetaRows)
  const croppingLossCols = computeCroppingLoss(rectsCols, cropMetaCols)

  // Occlusion from minimals
  const normalsMeta = new Map<string, NormItem>()
  for (const n of normals) normalsMeta.set(n.id, n)

  const placedMinRows = placeMinimalsBest(cont, minimals, rectsRows, normalsMeta, params)
  const placedMinCols = placeMinimalsBest(cont, minimals, rectsCols, normalsMeta, params)

  const totalRows = croppingLossRows + placedMinRows.occlusionLoss
  const totalCols = croppingLossCols + placedMinCols.occlusionLoss

  if (totalRows <= totalCols) {
    return {
      rects: [...rectsRows, ...placedMinRows.rects],
      orientation: "rows",
      croppingLoss: croppingLossRows,
      occlusionLoss: placedMinRows.occlusionLoss
    }
  } else {
    return {
      rects: [...rectsCols, ...placedMinCols.rects],
      orientation: "cols",
      croppingLoss: croppingLossCols,
      occlusionLoss: placedMinCols.occlusionLoss
    }
  }
}
