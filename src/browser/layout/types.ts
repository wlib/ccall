export type Level = "minimal" | "normal" | "important" | "maximal"

export interface VideoItem {
  id: string
  aspect: number // width / height > 0
  level: Level
  // Optional per-item override to fine-tune loss weighting
  priorityWeight?: number
}

export interface Rect {
  id: string
  x: number
  y: number
  w: number
  h: number
  z: number
}

export interface Container {
  W: number
  H: number
}

export interface LayoutParams {
  margin: number // inset from container edges
  gap: number // spacing between tiles

  // Minimal overlay: constant area with width/height constraints
  minimalArea: number // px^2 (constant across all minimal tiles)
  minimalMinWidth: number
  minimalMaxWidth: number
  minimalMinHeight: number
  minimalMaxHeight: number
  minimalCornerPreference: Array<"br" | "tr" | "bl" | "tl">
  minimalOrientation: "auto" | "vertical" | "horizontal"

  // Important tiles get more share among non-overlays
  importantMultiplier: number

  // Cropping loss weights by level
  croppingWeightMinimal: number
  croppingWeightNormal: number
  croppingWeightImportant: number
  croppingWeightMaximal: number

  // Occlusion penalty increases for larger-share normals
  occlusionSizeBias: number
}

export interface LayoutResult {
  rects: Rect[]
  orientation: "rows" | "cols" | "maximal"
  croppingLoss: number
  occlusionLoss: number
}

// Internal meta for normal/important tiles
export interface NormItem {
  id: string
  aspect: number
  sizeShare: number
  priority: number
}
