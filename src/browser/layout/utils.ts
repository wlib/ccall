export const clamp = (min: number, x: number, max: number) => Math.max(min, Math.min(x, max))

export const weightedMedian = (values: number[], weights: number[]): number => {
  const idx = values.map((_, i) => i)
  idx.sort((i, j) => (values[i] === values[j] ? i - j : values[i] < values[j] ? -1 : 1))
  const total = weights.reduce((s, w) => s + w, 0)
  let acc = 0
  for (const i of idx) {
    acc += weights[i]
    if (acc >= total / 2) return values[i]
  }
  return values[idx[idx.length - 1]]
}

export const overlapArea = (
  a: {
    x: number
    y: number
    w: number
    h: number
  },
  b: {
    x: number
    y: number
    w: number
    h: number
  }
) => {
  const x1 = Math.max(a.x, b.x)
  const y1 = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.w, b.x + b.w)
  const y2 = Math.min(a.y + a.h, b.y + b.h)
  const w = x2 - x1
  const h = y2 - y1
  return w > 0 && h > 0 ? w * h : 0
}
