// A token bucket per key, in memory. The room's actor holds these: it is the one place that sees every join, ring,
// call and signal of its room, so it needs no binding or store of its own. Hibernation forgets them, and an object only
// hibernates when nothing has used it for a while, so a client calling fast keeps the counts alive

export type Limit = { capacity: number; per: number }

export const limiter = ({ capacity, per }: Limit) => {
  const buckets = new Map<string, { tokens: number; at: number }>()
  return {
    /** Takes a token for the key at the time given, and says whether there was one */
    take: (key: string, now: number) => {
      const kept = buckets.get(key)
      const tokens = Math.min(
        capacity,
        (kept?.tokens ?? capacity) + (kept ? ((now - kept.at) * capacity) / per : 0)
      )
      if (buckets.size > 1_000 && !kept)
        for (const [stale, bucket] of buckets) if (now - bucket.at > per) buckets.delete(stale)
      if (tokens < 1) {
        buckets.set(key, { tokens, at: now })
        return false
      }
      buckets.set(key, { tokens: tokens - 1, at: now })
      return true
    }
  }
}

/**
 * Joins per room, rings per room, calls (for TURN credentials) per peer, and signals per peer: a peer joining a full
 * room may send each of the 7 others a few descriptions and a few dozen candidates at once, as TURN alone gives
 * several
 */
export const LIMITS = {
  join: { capacity: 20, per: 60_000 },
  ring: { capacity: 2, per: 30_000 },
  api: { capacity: 60, per: 60_000 },
  signal: { capacity: 600, per: 60_000 }
} satisfies Record<string, Limit>
