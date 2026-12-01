// What's around the views: the header, with where the call is and the room's link to copy, the icons, and the page
// after leaving

import { r, isReactive, type MaybeReactive, type Read } from "bruh/reactive"

/** An icon from c.css, drawn in the text's color */
export const Icon = ({ name }: { name: MaybeReactive<string> }) => (
  <span
    class={typeof name === "string" ? `icon icon-${name}` : r(() => `icon icon-${name.value}`)}
    aria-hidden="true"
  />
)

/** A round control with its state in words under it: on, off, a problem, or Leave, as c.css draws each */
export const Control = ({
  icon,
  label,
  tone = "on",
  name,
  pressed,
  onclick
}: {
  icon: MaybeReactive<string>
  label: MaybeReactive<string>
  tone?: MaybeReactive<"on" | "off" | "problem" | "leave">
  /** Its name, where its label is its state */
  name?: Read<string>
  /** Whether it's on, for a toggle */
  pressed?: Read<boolean | undefined>
  onclick: () => void
}) => (
  <button
    type="button"
    class={isReactive(tone) ? r(() => `control ${tone.value}`) : `control ${tone}`}
    aria-label={name}
    aria-pressed={pressed && r(() => (pressed.value === undefined ? null : pressed.value ? "true" : "false"))}
    onclick={onclick}
  >
    <span class="disc">
      <Icon name={icon} />
    </span>
    <span class="label">{label}</span>
  </button>
)

/**
 * The room's whole link, to send to whoever's wanted on the call: shared by the system's share sheet where there is
 * one, as on phones, or copied
 */
export const Share = ({ isLarge = false }: { isLarge?: boolean }) => {
  const canShare = "share" in navigator
  const isCopied = r(false)
  const share = async () => {
    if (canShare) return navigator.share({ title: "ccall", text: "Join my call", url: location.href }).catch(() => {})
    try {
      await navigator.clipboard.writeText(location.href)
    } catch {
      return
    }
    isCopied.value = true
    setTimeout(() => (isCopied.value = false), 2_000)
  }
  return (
    <button
      type="button"
      class={isLarge ? "button primary" : "pill"}
      onclick={() => void share()}
    >
      <Icon name={r(() => (isCopied.value ? "check" : canShare ? "share" : "link"))} />
      <span>{() => (canShare ? "Share link" : isCopied.value ? "Copied" : "Copy link")}</span>
    </button>
  )
}

/** The page's head: where the call is, and the link to send to more people while there's a call to send it to */
export const Header = ({ status }: { status: Read<string> }) => {
  const isCall = r(() => !!status.value)
  return (
    <header>
      <span class="brand">ccall</span>
      <p
        class="status"
        role="status"
      >
        {status}
      </p>
      {() => (isCall.value ? <Share /> : null)}
    </header>
  )
}

/** A sentence in place of the call, and at most one thing to do about it: Rejoin, or Try again */
export const Message = ({
  title,
  action,
  recording
}: {
  title: string
  action?: { label: string; onclick: () => void }
  recording?: { url: Read<string | undefined> }
}) => (
  <section class="message card">
    <h1 class="display">{title}</h1>
    {action ? (
      <button
        type="button"
        class="button primary large"
        onclick={action.onclick}
      >
        {action.label}
      </button>
    ) : null}
    {() =>
      recording?.url.value ? (
        <a
          class="link"
          href={recording.url.value}
          download="ccall.webm"
        >
          Save your recording
        </a>
      ) : null
    }
  </section>
)
