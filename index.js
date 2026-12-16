import { connect, conectado } from './src/connection.js'
import { Cola } from './src/queue.js'
import { detectMedia, procesarMedia } from './src/sticker.js'
import { sendSoundSticker } from './src/sound-sticker.js'
import { moderar } from './src/moderation.js'
import { limpiarHuerfanos } from './src/cleanup.js'
import { logger, logPeticion, logStickerOk, logStickerErr } from './src/logger.js'

limpiarHuerfanos()
const cola = new Cola()
let sockRef = null

async function reaccionar(msg, emoji) {
  try { await sockRef.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }) } catch {}
}

async function procesarSticker(msg) {
  if (!conectado) return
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
      await sockRef.sendMessage(jid, { text: 'Envíame imagen o video, audio solo no sirve.' }, { quoted: msg })
      return
    }

    if (res.kind === 'sound-sticker') {
      await sendSoundSticker(sockRef, jid, {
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

    await sockRef.sendMessage(jid, { sticker: res.buffer }, { quoted: msg })
    await reaccionar(msg, '🟢')
    logStickerOk(msg, res, Date.now() - t0)
  } catch (e) {
    logStickerErr(msg, e, Date.now() - t0)
    await reaccionar(msg, '🔴')
    const txt = e.code === 'TOO_BIG' ? 'Supera 1000KB.' : 'Error creando sticker.'
    await sockRef.sendMessage(jid, { text: txt }, { quoted: msg })
  }
}

function onMessage({ messages, type }) {
  if (type !== 'notify') return
  for (const msg of messages) {
    if (!msg.message || !msg.key?.id) continue
    const from = msg.key.remoteJid
    if (!from || from.includes('@broadcast') || from.includes('status')) continue
    if (msg.key.fromMe) continue

    // Moderación en grupos (siempre activa, independiente de stickers)
    if (from.endsWith('@g.us')) {
      moderar(sockRef, msg).catch(e => logger.error(`[mod] ${e.message}`))
    }

    // Stickers (imagen/video)
    const m = detectMedia(msg)
    if (!m) continue
    if (!cola.agregar(() => procesarSticker(msg))) reaccionar(msg, '🔴')
  }
}

process.on('uncaughtException', (e) => logger.error(`uncaught: ${e.message}`))
process.on('unhandledRejection', (e) => logger.error(`unhandled: ${e?.message || e}`))

sockRef = await connect(onMessage)