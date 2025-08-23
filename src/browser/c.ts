import PartySocket from "partysocket"
import type { ClientMessage, ServerMessage } from "../common/messages"
import { VideoLayoutManager } from "./layout"

navigator.serviceWorker.register("/sw.js").then(async () => {
  await Notification.requestPermission()
})

const statusEl = document.querySelector("#status")!
const roomEl = document.querySelector("#room")!
const mainEl = document.querySelector("main")!

const layoutManager = new VideoLayoutManager()
const videosEl = layoutManager.container
videosEl.id = "videos"
mainEl.append(videosEl)

const url = new URL(location.href)

const roomId = (() => {
  const m = location.pathname.match(/^\/c\/([^/?#]+)/)
  return m ? decodeURIComponent(m[1]) : ""
})()

roomEl.textContent = roomId || "(none)"
const setStatus = (msg: string) => {
  statusEl.textContent = msg
  console.log("[status]", msg)
}

const cloudflareIceServers = await fetch("/api/get-ice").then(async res => {
  try {
    if (res.ok) return await res.json()
  } catch {}
  return []
})

const rtcConfig = {
  iceServers: [
    ...cloudflareIceServers,
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:global.stun.twilio.com:3478",
        "stun:stun.cloudflare.com:3478",
        "stun:stun.services.mozilla.com:3478"
      ]
    }
  ]
}

// Local media
const localStream = await navigator.mediaDevices
  .getUserMedia({
    video: url.searchParams.get("video") !== "false",
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  })
  .catch(err => {
    console.error("getUserMedia failed", err)
    setStatus("Failed to get camera/mic. Check permissions and try again.")
    throw err
  })

layoutManager.addStream(localStream, { isSelf: true })

const ws = new PartySocket({
  host: location.host,
  party: "room",
  room: roomId
})

let myId = ""
const pcs = new Map<string, RTCPeerConnection>() // remoteId -> RTCPeerConnection

function removeRemote(remoteId: string) {
  const pc = pcs.get(remoteId)
  if (pc) {
    pcs.delete(remoteId)
    try {
      pc.close()
    } catch {}
  }
  updatePeerCount()
}

function updatePeerCount() {
  const n = pcs.size
  const s = n === 0 ? "No peers connected" : n === 1 ? "1 peer" : `${n} peers`
  setStatus(`Connected as ${myId || "…"} • ${s}`)
}

function send(msg: ClientMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg))
  }
}

function makePc(remoteId: string) {
  if (pcs.has(remoteId)) return pcs.get(remoteId)!

  const pc = new RTCPeerConnection(rtcConfig)
  pcs.set(remoteId, pc)

  // Add all local tracks
  for (const track of localStream.getTracks()) {
    pc.addTrack(track, localStream)
  }

  // Remote media
  pc.addEventListener("track", e => {
    const stream = e.streams[0]
    if (!stream) return
    layoutManager.addStream(stream)
  })

  // Trickle ICE
  pc.addEventListener("icecandidate", e => {
    if (e.candidate) {
      send({
        type: "ice",
        to: remoteId,
        candidate: e.candidate
      })
    }
  })

  pc.addEventListener("connectionstatechange", () => {
    console.log(`[pc ${myId}->${remoteId}] state`, pc.connectionState)
    if (
      pc.connectionState === "failed" ||
      pc.connectionState === "closed" ||
      pc.connectionState === "disconnected"
    ) {
      // Give it a moment before cleanup in case of transient blips
      setTimeout(() => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          removeRemote(remoteId)
        }
      }, 2000)
    }

    if (Notification.permission === "granted") {
      new Notification("📞 Peer connected", {
        silent: false,
        requireInteraction: true
      })
    }

    updatePeerCount()
  })

  pc.addEventListener("icecandidateerror", e => {
    console.warn(`[pc ${myId}->${remoteId}] ICE candidate error`, e)
  })

  return pc
}

async function startOffer(remoteId: string) {
  const pc = makePc(remoteId)
  // Optional: create a datachannel to ensure negotiation starts
  pc.createDataChannel("dc")

  const offer = await pc.createOffer()
  await pc.setLocalDescription(offer)
  send({
    type: "sdp",
    to: remoteId,
    description: pc.localDescription!
  })
}

async function handleSdp(from: string, description: RTCSessionDescriptionInit) {
  const pc = makePc(from)
  if (description.type === "offer") {
    await pc.setRemoteDescription(description)
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    send({
      type: "sdp",
      to: from,
      description: pc.localDescription!
    })
  } else if (description.type === "answer") {
    await pc.setRemoteDescription(description)
  }
}

async function handleIce(from: string, candidate: RTCIceCandidateInit) {
  const pc = pcs.get(from) || makePc(from)
  try {
    await pc.addIceCandidate(candidate)
  } catch (err) {
    console.warn("addIceCandidate error", err)
  }
}

ws.addEventListener("open", () => {
  setStatus("Signaling connected. Waiting for welcome…")
})

ws.addEventListener("message", async ev => {
  let parsed: ServerMessage
  try {
    parsed = JSON.parse(ev.data)
  } catch {
    return
  }

  switch (parsed.type) {
    case "welcome": {
      myId = parsed.id
      setStatus(`Joined room. Your id: ${myId}`)
      // Initiate offers to existing peers deterministically
      for (const peerId of parsed.peers) {
        if (myId < peerId) {
          startOffer(peerId)
        }
      }
      updatePeerCount()
      break
    }
    case "peer-join": {
      const peerId = parsed.id
      // Only the lower-id peer starts the offer
      if (myId < peerId) {
        startOffer(peerId)
      }
      break
    }
    case "peer-leave": {
      removeRemote(parsed.id)
      break
    }
    case "sdp": {
      await handleSdp(parsed.from, parsed.description)
      break
    }
    case "ice": {
      await handleIce(parsed.from, parsed.candidate)
      break
    }
  }
})

ws.addEventListener("close", () => {
  setStatus("Signaling closed.")
})
ws.addEventListener("error", () => {
  setStatus("Signaling error.")
})

// Keepalive pings to prevent idle timeouts
const pingIv = setInterval(() => {
  send({ type: "ping" })
}, 20000)
