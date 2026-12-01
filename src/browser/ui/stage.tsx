// The stage: a tile for each person, placed by the grid (grid.mts), and with one other person, yours in the stage's
// corner, over theirs only where theirs reaches it. The stage measures itself and its gap, which CSS decides, and
// gives each tile its place as custom properties; CSS sizes and moves the tiles by them, keeping each tile's aspect,
// and animates every change, as when the stage turns, someone joins or leaves, or a video changes shape. A tile shows
// its person's video, or their initial where there's no video track (a camera turned off still sends black, which
// can't be told apart), their name, and how their connection is (peer.mts). Yours offers to add your name, which is
// never needed. Where the browser won't play the others' sound until someone taps the page, as Chrome and Firefox may
// not, one large "Tap to hear everyone" covers the stage, which any tap clears

import { r, own, watch, type Read, type Write } from "bruh/reactive"
import { MemoMap } from "bruh/components/misc"
import type { BruhChild } from "bruh/browser"
import type { Peer } from "../../common/room.mts"
import { type Device, controlOf } from "../device.mts"
import { type Size, type Tile as Place, arrange, grid } from "../grid.mts"
import { audioContext } from "../inputs.mts"
import type { Link } from "../media.mts"
import { UNVERIFIED, peerNote } from "../peer.mts"
import { Icon } from "./chrome.tsx"
import { Video, streamOf } from "./video.tsx"

const SELF = "self"

/** Until a video says its shape, a tile's is a camera's usual */
const ASPECT = 16 / 9

const initialOf = (name: string) => [...name.trim()][0]?.toUpperCase()

export type Self = {
  stream: Read<MediaStream | undefined>
  /** The name this device gave, if any */
  name: Read<string | undefined>
  rename: (name: string) => void
  camera: Read<Device>
  microphone: Read<Device>
}

/** Your name, added in place on your tile, where you haven't given one: never asked for, only offered */
const AddName = ({ rename }: { rename: (name: string) => void }) => {
  const isEditing = r(false)
  return () =>
    isEditing.value ? (
      <input
        class="name-field"
        aria-label="Your name"
        placeholder="Your name"
        maxlength={40}
        autocomplete="nickname"
        enterkeyhint="done"
        // Focused once it's in the page, still within the tap, as iOS shows its keyboard only for focus a tap gives
        bruh={{ ref: input => queueMicrotask(() => input.focus()) }}
        onkeydown={event => event.key === "Enter" && event.currentTarget.blur()}
        onblur={event => {
          isEditing.value = false
          if (event.currentTarget.value.trim()) rename(event.currentTarget.value)
        }}
      />
    ) : (
      <button
        type="button"
        class="add-name"
        onclick={() => (isEditing.value = true)}
      >
        Add your name
      </button>
    )
}

export const Stage = ({
  others,
  peers,
  link,
  self,
  speaker
}: {
  /** Everyone else in the room, in the order they joined */
  others: Read<string[]>
  peers: Read<Record<string, Peer>>
  /** A person's connection, while there's one */
  link: (peer: string) => Read<Link | undefined>
  self: Self
  speaker: Read<string | undefined>
}) => {
  const stage = r<Size & { gap: number }>(
    { width: 0, height: 0, gap: 0 },
    { isEqual: (a, b) => a.width === b.width && a.height === b.height && a.gap === b.gap }
  )
  const aspects = new Map<string, Write<number>>()
  // Near enough is the same, as a video's resolution steps up and down, which rounds its aspect a little each time
  const aspectOf = (id: string) => {
    if (!aspects.has(id)) aspects.set(id, r(ASPECT, { isEqual: (a, b) => Math.abs(a - b) < 0.02 }))
    return aspects.get(id)!
  }

  // No places until the stage has a size, so tiles appear where they go rather than growing out of its corner
  const layout = r(() => {
    const { grid: ids, over } = arrange(others.value, SELF)
    if (!stage.value.width || !stage.value.height) return { places: new Map<string, Place>(), over }
    const { tiles } = grid(
      ids.map(id => aspectOf(id).value),
      stage.value,
      stage.value.gap
    )
    return { places: new Map(ids.map((id, i) => [id, tiles[i]])), over }
  })

  //#region Sound the browser won't play until a tap

  let element: HTMLElement | undefined
  const isSoundBlocked = r(false)
  /** Plays everyone's sound, from a tap, which lets the browser play it */
  const hear = () => {
    isSoundBlocked.value = false
    audioContext()
    for (const video of element?.querySelectorAll("video") ?? []) if (!video.muted) void video.play().catch(() => {})
  }
  // Any tap at all, anywhere, is enough
  watch([isSoundBlocked], () => {
    if (!isSoundBlocked.peek()) return
    const options = { capture: true, once: true }
    addEventListener("click", hear, options)
    addEventListener("keydown", hear, options)
    return () => {
      removeEventListener("click", hear, options)
      removeEventListener("keydown", hear, options)
    }
  })

  //#endregion

  const Tile = ({ id, name, children }: { id: string; name: Read<string | undefined>; children: BruhChild }) => {
    const place = r(() => layout.value.places.get(id))
    const initial = r(() => initialOf(name.value ?? ""))
    const px = (n: number | undefined) => (n === undefined ? null : `${n}px`)
    return (
      <figure
        class={{ tile: true, self: id === SELF, over: r(() => layout.value.over === id) }}
        // Shown once it has a place, where it fades in, rather than growing out of the corner
        hidden={r(() => !place.value && layout.value.over !== id)}
        style={{
          "--x": r(() => px(place.value?.x)),
          "--y": r(() => px(place.value?.y)),
          "--width": r(() => px(place.value?.width)),
          "--aspect": r(() => String(aspectOf(id).value))
        }}
      >
        <span
          class="initial"
          aria-hidden="true"
        >
          {() => initial.value ?? <Icon name="person" />}
        </span>
        {children}
      </figure>
    )
  }

  const Remote = ({ id }: { id: string }) => {
    const name = r(() => peers.value[id]?.name)
    const connection = link(id)
    const tracks = r(() => connection.value?.tracks.value ?? [])
    const stream = streamOf(() => tracks.value)
    const status = r(() => connection.value?.status.value ?? "connecting")
    const note = r(() => peerNote(status.value))
    const isRefused = r(() => status.value === "not verified")
    return (
      <Tile
        id={id}
        name={name}
      >
        <Video
          stream={stream}
          speaker={speaker}
          hidden={r(() => !tracks.value.some(({ kind }) => kind === "video"))}
          onaspect={aspect => (aspectOf(id).value = aspect)}
          onblocked={() => (isSoundBlocked.value = true)}
        />
        <figcaption>
          <span class="name">{name}</span>
        </figcaption>
        {() =>
          note.value ? (
            <span class={{ badge: true, problem: isRefused }}>
              <Icon name={isRefused.value ? "alert" : "pending"} />
              {note.value}
            </span>
          ) : null
        }
        {() => (isRefused.value ? <p class="why">{UNVERIFIED}</p> : null)}
      </Tile>
    )
  }

  const camera = r(() => controlOf(self.camera.value, "camera"))
  const isMuted = r(() => controlOf(self.microphone.value, "microphone").tone !== "on")
  const hasName = r(() => !!self.name.value)

  return (
    <div
      class="stage"
      bruh={{
        ref: made => {
          element = made
          const observer = new ResizeObserver(() => {
            stage.value = {
              width: made.clientWidth,
              height: made.clientHeight,
              gap: parseFloat(getComputedStyle(made).columnGap) || 0
            }
          })
          observer.observe(made)
          own(() => observer.disconnect())
        }
      }}
    >
      <MemoMap items={others}>{(id: string) => <Remote id={id} />}</MemoMap>
      <Tile
        id={SELF}
        name={self.name}
      >
        <Video
          stream={self.stream}
          muted
          mirrored
          hidden={r(() => !self.stream.value || camera.value.tone !== "on")}
          onaspect={aspect => (aspectOf(SELF).value = aspect)}
        />
        <figcaption>
          {() => (isMuted.value ? <Icon name="mic-off" /> : null)}
          <span class="name">You</span>
          {() => (hasName.value ? null : <AddName rename={self.rename} />)}
        </figcaption>
      </Tile>
      {() =>
        isSoundBlocked.value ? (
          <button
            type="button"
            class="hear"
            onclick={hear}
          >
            <Icon name="sound" />
            Tap to hear everyone
          </button>
        ) : null
      }
    </div>
  )
}
