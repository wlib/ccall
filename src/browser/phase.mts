// Where the person is in the call, as a pure transition of what happens. Opening a room's link is joining it: there's
// no lobby, nothing to fill in, and no button to press. Joining becomes the call once the room has this page in it;
// losing that, as when the socket drops, is still the call, rejoining. A join the room refuses, as when it's full, is
// a calm sentence and Try again; leaving is for good, until Rejoin. A link without its secret can't join at all. The
// page renders from the phase, and its effects follow it: wanting to be in the room is joining or the call, and
// leaving closes everything

export type Phase =
  | { kind: "joining" }
  | { kind: "in call"; isMember: boolean }
  | { kind: "refused"; reason: string }
  | { kind: "left" }
  /** The link is missing the part only its people have, so the call can't be joined from it */
  | { kind: "incomplete" }

export type PhaseEvent =
  /** The room as decided has this page, or doesn't */
  | { kind: "member"; isMember: boolean }
  /** The room refused a join */
  | { kind: "refused"; reason: string }
  /** The person pressed Leave */
  | { kind: "leave" }
  /** The person pressed Try again, after a refusal */
  | { kind: "retry" }

/** Where a page opened on a room's link starts: joining, if the link is whole */
export const opened = (isWhole: boolean): Phase => (isWhole ? { kind: "joining" } : { kind: "incomplete" })

export const stepPhase = (phase: Phase, event: PhaseEvent): Phase => {
  switch (event.kind) {
    case "member":
      if (phase.kind === "joining") return event.isMember ? { kind: "in call", isMember: true } : phase
      return phase.kind === "in call" ? { kind: "in call", isMember: event.isMember } : phase
    case "refused":
      return isWanted(phase) ? { kind: "refused", reason: event.reason } : phase
    case "leave":
      return isWanted(phase) ? { kind: "left" } : phase
    case "retry":
      return phase.kind === "refused" ? { kind: "joining" } : phase
  }
}

/** Whether to be in the room: from opening the link until a refusal or Leave */
export const isWanted = (phase: Phase) => phase.kind === "joining" || phase.kind === "in call"

/** What a link that isn't whole says, as it can't join */
export const INCOMPLETE = "This link isn't complete. Ask for it again, and open all of it."

/** Why the room refused, said calmly, for anyone */
export const refusalOf = (reason: string) =>
  /full/i.test(reason)
    ? "This call is full right now. Try again when someone leaves."
    : /too many/i.test(reason)
      ? "Lots of people are joining right now. Try again in a minute."
      : "Couldn't join this call. Try again in a moment."

const others = (count: number) => (count === 1 ? "1 other person" : `${count} other people`)

/** The header's line: where the call is, plainly, and nothing where there's no call, which says so itself */
export const statusOf = ({
  phase,
  isConnected,
  isOnline,
  others: count
}: {
  phase: Phase
  isConnected: boolean
  isOnline: boolean
  others: number
}) =>
  !isWanted(phase)
    ? ""
    : !isOnline
      ? "No internet. Waiting to reconnect…"
      : !isConnected || phase.kind === "joining" || !phase.isMember
        ? "Connecting…"
        : count === 0
          ? "Just you so far"
          : `You and ${others(count)}`
