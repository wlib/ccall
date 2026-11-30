// The tiles: this device's own and one per other peer, placed by the pure layout as `style` bindings. A tile's size
// follows its video's aspect, and a click cycles how much room it takes. A peer's tile shows its connection's
// tracks, that it's still connecting, or why the connection was refused

import { r, own, type Read, type Write } from "bruh/reactive"
import { MemoMap } from "bruh/components/misc"
import type { BruhChild } from "bruh/browser"
import type { Peer } from "../../common/room.mts"
import { layoutVideos } from "../layout/layout.ts"
import type { Container, Level, Rect } from "../layout/types.ts"
import type { Media } from "../media.mts"
import { Video, streamOf } from "./video.tsx"

const SELF = "self"
const ORDER: Level[] = ["minimal", "normal", "important", "maximal"]

const isSameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((item, i) => item === b[i])

const isSameRect = (a: Rect | undefined, b: Rect | undefined) =>
  a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.z === b.z)

export const Stage = ({
  peers,
  me,
  media,
  self,
  speaker
}: {
  peers: Read<Record<string, Peer>>
  me: Read<string | undefined>
  media: Read<Media | undefined>
  self: Read<MediaStream | undefined>
  speaker: Read<string | undefined>
}) => {
  const size = r<Container>({ W: 0, H: 0 }, { isEqual: (a, b) => a.W === b.W && a.H === b.H })
  const levels = new Map<string, Write<Level>>()
  const aspects = new Map<string, Write<number>>()
  const levelOf = (id: string) => {
    if (!levels.has(id)) levels.set(id, r<Level>(id === SELF ? "minimal" : "normal"))
    return levels.get(id)!
  }
  const aspectOf = (id: string) => {
    if (!aspects.has(id)) aspects.set(id, r(16 / 9))
    return aspects.get(id)!
  }

  const others = r(() => Object.keys(peers.value).filter(id => id !== me.value), { isEqual: isSameList })
  const layout = r(() =>
    layoutVideos(
      size.value,
      [SELF, ...others.value].map(id => ({
        id,
        aspect: aspectOf(id).value,
        level: levelOf(id).value
      }))
    )
  )

  /** One level more, round to the least; one tile at most takes the whole stage */
  const cycle = (id: string) => {
    const level = levelOf(id)
    const next = ORDER[(ORDER.indexOf(level.peek()) + 1) % ORDER.length]
    if (next === "maximal")
      for (const [other, kept] of levels)
        if (other !== id && kept.peek() === "maximal") kept.value = "normal"
    level.value = next
  }

  const Tile = ({ id, children }: { id: string; children: BruhChild }) => {
    const rect = r(() => layout.value.rects.find(rect => rect.id === id), { isEqual: isSameRect })
    const px = (f: (rect: Rect) => number) => r(() => (rect.value ? `${f(rect.value)}px` : null))
    return (
      <div
        class={{ tile: true, self: id === SELF }}
        onclick={() => cycle(id)}
        style={{
          left: px(({ x }) => x),
          top: px(({ y }) => y),
          width: px(({ w }) => w),
          height: px(({ h }) => h),
          "z-index": r(() => rect.value?.z ?? null),
          display: r(() => (rect.value ? null : "none"))
        }}
      >
        {children}
      </div>
    )
  }

  const Remote = ({ id }: { id: string }) => {
    const peer = r(() => peers.value[id])
    const link = r(() => media.value?.link(id))
    const stream = streamOf(() => link.value?.tracks.value ?? [])
    const refused = r(() => link.value?.refused.value)
    const isConnected = r(() => link.value?.state.value === "connected")
    return (
      <Tile id={id}>
        <Video
          stream={stream}
          speaker={speaker}
          onaspect={aspect => (aspectOf(id).value = aspect)}
        />
        <span class="name">{() => peer.value?.name ?? ""}</span>
        {() =>
          refused.value ? (
            <span class="waiting refused">{refused.value}</span>
          ) : stream.value || isConnected.value ? null : (
            <span class="waiting">Connecting…</span>
          )
        }
      </Tile>
    )
  }

  return (
    <div
      class="stage"
      bruh={{
        ref: stage => {
          const observer = new ResizeObserver(
            () => (size.value = { W: stage.clientWidth, H: stage.clientHeight })
          )
          observer.observe(stage)
          own(() => observer.disconnect())
        }
      }}
    >
      <Tile id={SELF}>
        <Video
          stream={self}
          muted
          mirrored
          onaspect={aspect => (aspectOf(SELF).value = aspect)}
        />
        <span class="name">You</span>
      </Tile>
      <MemoMap items={others}>{(id: string) => <Remote id={id} />}</MemoMap>
    </div>
  )
}
