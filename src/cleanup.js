import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'peticiones')

export function crearCarpeta(id) {
  const dir = path.join(BASE, id)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function borrarCarpeta(id) {
  try { fs.rmSync(path.join(BASE, id), { recursive: true, force: true }) } catch {}
}

export function limpiarHuerfanos() {
  try {
    if (!fs.existsSync(BASE)) return
    for (const d of fs.readdirSync(BASE))
      fs.rmSync(path.join(BASE, d), { recursive: true, force: true })
  } catch {}
}