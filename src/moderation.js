import { logger } from './logger.js'

const adminCache = new Map()      // groupJid -> { admins: Set, expires: 0 }
const ADMIN_CACHE_MS = 30000
const recentMessages = new Map()  // groupJid -> [{ msg, senderJid, borrable }]
const MAX_RECENT = 100

async function getAdmins(sock, groupJid) {
  const cached = adminCache.get(groupJid)
  if (cached && cached.expires > Date.now()) return cached.admins

  try {
    const meta = await sock.groupMetadata(groupJid)
    const admins = new Set()
    for (const p of meta.participants) {
      if (p.admin === 'admin' || p.admin === 'superadmin') admins.add(p.id)
    }
    adminCache.set(groupJid, { admins, expires: Date.now() + ADMIN_CACHE_MS })
    return admins
  } catch (e) {
    logger.error(`[mod] metadata falló: ${e.message}`)
    return new Set()
  }
}

function esAdmin(senderJid, admins) {
  if (!senderJid) return false
  if (admins.has(senderJid)) return true
  const num = senderJid.split('@')[0].split(':')[0]
  for (const a of admins) {
    if (a.split('@')[0].split(':')[0] === num) return true
  }
  return false
}

function esBorrable(msg) {
  const m = msg.message
  if (!m) return false
  const inner = m.ephemeralMessage?.message
    || m.viewOnceMessage?.message
    || m.viewOnceMessageV2?.message
    || m
  if (inner.stickerMessage) return true
  if (inner.conversation) return true
  if (inner.extendedTextMessage?.text) return true
  return false
}

async function borrar(sock, groupJid, msg) {
  try { await sock.sendMessage(groupJid, { delete: msg.key }); return true }
  catch { return false }
}

function guardarReciente(groupJid, msg, senderJid, borrable) {
  let list = recentMessages.get(groupJid)
  if (!list) { list = []; recentMessages.set(groupJid, list) }
  list.push({ msg, senderJid, borrable })
  if (list.length > MAX_RECENT) list.shift()
}

async function limpiarTodosRecientes(sock, groupJid, admins) {
  const list = recentMessages.get(groupJid)
  if (!list || !list.length) return 0
  let borrados = 0
  for (const item of list) {
    if (!item.borrable) continue
    if (esAdmin(item.senderJid, admins)) continue
    if (await borrar(sock, groupJid, item.msg)) borrados++
  }
  recentMessages.set(groupJid, [])
  return borrados
}

// Detecta spam: 3+ mensajes seguidos del mismo usuario en ráfaga
const spamTracker = new Map() // groupJid -> { sender, count }

function esSpam(groupJid, senderJid) {
  const t = spamTracker.get(groupJid)
  if (!t || t.sender !== senderJid) {
    spamTracker.set(groupJid, { sender: senderJid, count: 1 })
    return false
  }
  t.count++
  if (t.count >= 3) {
    spamTracker.delete(groupJid)
    return true
  }
  return false
}

export async function moderar(sock, msg) {
  const groupJid = msg.key.remoteJid
  if (!groupJid || !groupJid.endsWith('@g.us')) return
  if (msg.key.fromMe) return

  const senderJid = msg.key.participant || msg.key.remoteJid
  if (!senderJid) return

  const admins = await getAdmins(sock, groupJid)
  const borrable = esBorrable(msg)

  guardarReciente(groupJid, msg, senderJid, borrable)

  if (esSpam(groupJid, senderJid)) {
    const borrados = await limpiarTodosRecientes(sock, groupJid, admins)
    logger.info(`[mod] SPAM en ${groupJid.split('@')[0]} — ${borrados} borrados`)
    return
  }

  if (esAdmin(senderJid, admins)) return

  if (borrable) {
    await borrar(sock, groupJid, msg)
  }
}