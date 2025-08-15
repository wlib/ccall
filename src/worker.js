import { DurableObject } from "cloudflare:workers";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Redirect "/" to "/c/<random>"
    if (request.method === 'GET' && url.pathname === '/') {
      const id = randomId();
      return Response.redirect(new URL(`/c/${id}`, url).href, 302);
    }

    // Serve the client HTML at /c/:id (you can remove this if hosting HTML elsewhere)
    if (request.method === 'GET' && url.pathname.startsWith('/c/')) {
      const req = new Request(new URL('/index.html', url), request);
      return env.ASSETS.fetch(req);
    }

    // WebSocket signaling endpoint routed to the Room Durable Object
    if (url.pathname.startsWith('/ws/')) {
      const roomId = decodeURIComponent(url.pathname.slice('/ws/'.length));
      if (!roomId) return new Response('Bad room id', { status: 400 });

      const id = env.ROOM.idFromName(roomId);
      const stub = env.ROOM.get(id);
      // Forward the original request (WebSocket upgrade) to the DO
      return stub.fetch(request);
    }

    return new Response('Not found', { status: 404 });
  }
};

// Durable Object: one instance per room id
export class Room extends DurableObject {
  constructor(state, env) {
    super(state, env);
  
    this.state = state;
    this.env = env;
    this.clients = new Map(); // peerId -> WebSocket
  }

  async fetch(request) {
    const upgrade = request.headers.get('Upgrade');
    if (upgrade !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    await this.handleSession(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleSession(ws) {
    ws.accept();

    // Assign a monotonic, short, lexicographically sortable id
    const next = (await this.state.storage.get('next')) || 1;
    const myId = toBase36(next);
    await this.state.storage.put('next', next + 1);

    // Snapshot current peers before adding self
    const peers = Array.from(this.clients.keys());

    // Register this client
    this.clients.set(myId, ws);

    // Send welcome with current peers
    safeSend(ws, {
      type: 'welcome',
      id: myId,
      peers
    });

    // Notify others about the new peer
    this.broadcastExcept(myId, { type: 'peer-join', id: myId });

    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      switch (msg.type) {
        case 'sdp':
        case 'ice': {
          const to = typeof msg.to === 'string' ? msg.to : '';
          const dst = this.clients.get(to);
          if (dst && dst.readyState === 1) {
            safeSend(dst, {
              type: msg.type,
              from: myId,
              ...(msg.type === 'sdp'
                ? { description: msg.description }
                : { candidate: msg.candidate })
            });
          }
          break;
        }
        case 'ping': {
          // ignore
          break;
        }
      }
    });

    const closeCleanup = () => {
      if (this.clients.get(myId) === ws) {
        this.clients.delete(myId);
        this.broadcastExcept(myId, { type: 'peer-leave', id: myId });
      }
      try {
        ws.close();
      } catch {}
    };

    ws.addEventListener('close', closeCleanup);
    ws.addEventListener('error', closeCleanup);
  }

  broadcastExcept(exceptId, msg) {
    const data = JSON.stringify(msg);
    for (const [id, ws] of this.clients) {
      if (id === exceptId) continue;
      if (ws.readyState === 1) {
        try {
          ws.send(data);
        } catch {}
      }
    }
  }
}

// Helpers
function randomId() {
  const b = new Uint8Array(8);
  crypto.getRandomValues(b);
  // 16 hex chars
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function toBase36(n) {
  return n.toString(36).padStart(3, '0'); // e.g., '00a', '00b'...
}

function safeSend(ws, obj) {
  try {
    ws.send(JSON.stringify(obj));
  } catch {}
}
