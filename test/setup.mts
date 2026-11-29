// The platform's globals the actor uses, as far as it uses them

class WebSocketRequestResponsePair {
  request: string
  response: string
  constructor(request: string, response: string) {
    this.request = request
    this.response = response
  }
}

Object.assign(globalThis, { WebSocketRequestResponsePair })
