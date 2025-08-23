export type NotificationData = {
  title?: string
  body?: string
  silent?: boolean
  requireInteraction?: boolean
  vibrate?: ReadonlyArray<number>
  url?: string
}
