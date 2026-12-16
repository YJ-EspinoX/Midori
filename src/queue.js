const LIMITE = 500

export class Cola {
  constructor() { this.items = []; this.procesando = false }
  agregar(t) {
    if (this.items.length >= LIMITE) return false
    this.items.push(t); this._tick(); return true
  }
  async _tick() {
    if (this.procesando) return
    const t = this.items.shift()
    if (!t) return
    this.procesando = true
    try { await t() } catch (e) { console.error(e?.message) }
    finally { this.procesando = false; setImmediate(() => this._tick()) }
  }
}