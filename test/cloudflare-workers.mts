// What the tests take of `cloudflare:workers`: the base class, which keeps what the platform gives an object

export class DurableObject<Env = unknown> {
  protected ctx: DurableObjectState
  protected env: Env
  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx
    this.env = env
  }
}
