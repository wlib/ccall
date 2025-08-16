export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1) Redirect "/" -> "/c/<random>"
    if (request.method === "GET" && url.pathname === "/") {
      const loc = new URL(`/c/${randomId()}`, url).toString();
      return Response.redirect(loc, 302);
    }

    // 2) Serve the HTML for any /c/:id
    if (request.method === "GET" && url.pathname.startsWith("/c/")) {
			const res = await env.ASSETS.fetch(new URL("/c/id.html", url));
      return new Response(res.body, {
        headers: {
          "Content-Type": "text/html"
        }
      })
    }

    // 3) WebSocket signaling into the room Durable Object
    if (url.pathname.startsWith("/ws/")) {
      const roomId = decodeURIComponent(url.pathname.slice("/ws/".length));
      if (!roomId) return new Response("Bad room id", { status: 400 });

      const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
      return stub.fetch(request);
    }

    return new Response("Not found", { status: 404 });
  }
};

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Map(); // id -> WebSocket
    this.seq = 1; // ephemeral per-DO instance
  }

  fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.handle(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  handle(ws) {
    ws.accept();

    const id = this.nextId();
    const peers = [...this.clients.keys()];
    this.clients.set(id, ws);

    send(ws, { type: "welcome", id, peers });
    this.broadcastExcept(id, { type: "peer-join", id });

    ws.addEventListener("message", (ev) => this.onMessage(id, ev));
    const cleanup = () => this.onClose(id, ws);
    ws.addEventListener("close", cleanup);
    ws.addEventListener("error", cleanup);
  }

  onMessage(fromId, ev) {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }

    if (msg.type === "sdp") {
      const to = this.clients.get(msg.to);
      if (to) send(to, { type: "sdp", from: fromId, description: msg.description });
      return;
    }

    if (msg.type === "ice") {
      const to = this.clients.get(msg.to);
      if (to) send(to, { type: "ice", from: fromId, candidate: msg.candidate });
      return;
    }

    // Ignore other message types (e.g., pings)
  }

  onClose(id, ws) {
    if (this.clients.get(id) !== ws) return;
    this.clients.delete(id);
    this.broadcastExcept(id, { type: "peer-leave", id });
    try {
      ws.close();
    } catch {}
  }

  broadcastExcept(exceptId, message) {
    const data = JSON.stringify(message);
    for (const [id, socket] of this.clients) {
      if (id === exceptId) continue;
      try {
        socket.send(data);
      } catch {}
    }
  }

  nextId() {
    // Short, readable, deterministic within this DO lifetime
    return (this.seq++).toString(36).padStart(3, "0");
  }
}

/* Helpers */

function send(ws, obj) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {}
}

function randomId() {
  // Short, URL-safe room ids
  return crypto.randomUUID().slice(0, 8);
}
