import { connect, conectado, sockActual } from './src/connection.js'
import { Cola } from './src/queue.js'
import { detectMedia, procesarMedia } from './src/sticker.js'
import { sendSoundSticker } from './src/sound-sticker.js'
import { moderar } from './src/moderation.js'
import { ejecutarLote } from './src/commands/lot.js'
import { limpiarHuerfanos } from './src/cleanup.js'
import { logger, logPeticion, logStickerOk, logStickerErr } from './src/logger.js'

const OWNER = '50496926150'

limpiarHuerfanos()
const cola = new Cola()

function esOwner(msg) {
  const sender = (msg.key.participant || msg.key.remoteJid || '').split('@')[0].split(':')[0]
  return sender === OWNER
}

async function reaccionar(msg, emoji) {
  if (!sockActual) return
  try { await sockActual.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }) } catch {}
}

async function procesarSticker(msg) {
  if (!conectado || !sockActual) return
  const jid = msg.key.remoteJid
  const media = detectMedia(msg)
  if (!media) return

  logPeticion(msg, media)
  const t0 = Date.now()
  await reaccionar(msg, '⏳️')

  try {
    const id = `${Date.now()}_${msg.key.id}`
    const res = await procesarMedia(id, media, msg)

    if (res.kind === 'audio') {
      await reaccionar(msg, '🔴')
      await sockActual.sendMessage(jid, { text: 'Envíame imagen o video, audio solo no sirve.' }, { quoted: msg })
      return
    }

    if (!conectado || !sockActual) return

    if (res.kind === 'sound-sticker') {
      await sendSoundSticker(sockActual, jid, {
        sticker: res.sticker,
        audio: res.audio,
        durationMs: res.seconds * 1000,
        isAnimated: true,
        quoted: msg,
      })
      await reaccionar(msg, '🟢')
      logStickerOk(msg, { buffer: res.sticker }, Date.now() - t0)
      return
    }

    await sockActual.sendMessage(jid, { sticker: res.buffer }, { quoted: msg })
    await reaccionar(msg, '🟢')
    logStickerOk(msg, res, Date.now() - t0)
  } catch (e) {
    logStickerErr(msg, e, Date.now() - t0)
    await reaccionar(msg, '🔴')
    let txt = 'Error creando sticker.'
    if (e.code === 'TOO_BIG') txt = 'Supera 1000KB.'
    else if (e.code === 'AUDIO_TOO_BIG') txt = 'Audio muy pesado, no cabe.'
    if (sockActual) {
      try { await sockActual.sendMessage(jid, { text: txt }, { quoted: msg }) } catch {}
    }
  }
}

function detectarComando(msg) {
  const m = msg.message
  if (!m) return null
  const texto = m.conversation || m.extendedTextMessage?.text || ''
  const t = texto.trim().toLowerCase()
  if (t === '.lot' || t === '.lote') return 'lot'
  return null
}

function onMessage({ messages, type }) {
  if (type !== 'notify') return
  for (const msg of messages) {
    if (!msg.message || !msg.key?.id) continue
    const from = msg.key.remoteJid
    if (!from || from.includes('@broadcast') || from.includes('status')) continue
    if (msg.key.fromMe) continue

    if (from.endsWith('@g.us') && sockActual) {
      moderar(sockActual, msg).catch(e => logger.error(`[mod] ${e.message}`))
    }

    const cmd = detectarComando(msg)
    if (cmd === 'lot' && sockActual) {
      if (!esOwner(msg)) {
        reaccionar(msg, '🔴')
        continue
      }
      ejecutarLote(sockActual, msg, from).catch(e => logger.error(`[lot] ${e.message}`))
      continue
    }

    const m = detectMedia(msg)
    if (!m) continue
    if (!cola.agregar(() => procesarSticker(msg))) reaccionar(msg, '🔴')
  }
}

process.on('uncaughtException', (e) => logger.error(`uncaught: ${e.message}`))
process.on('unhandledRejection', (e) => logger.error(`unhandled: ${e?.message || e}`))

await connect(onMessage)