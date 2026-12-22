import fs from 'node:fs/promises'
import path from 'node:path'
import { downloadMediaMessage } from '@itsmelody/baileys'
import { searchSpotsaver, getSpotsaverMp3, MAX_AUDIO_BYTES } from '../libraries/spotsaver.js'

function cleanFileName(name) {
  return String(name || 'audio').replace(/[\\/:*?"<>|]/g, '_').trim()
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

const CONCURRENCY = 5
const PAUSE_BETWEEN = 2500

export async function ejecutarLote(sock, msg, jid) {
  const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage
  if (!quoted?.documentMessage) {
    return sock.sendMessage(jid, { text: 'Responde a un archivo .txt con .lot' }, { quoted: msg })
  }

  const docMsg = {
    message: { documentMessage: quoted.documentMessage },
    key: {
      remoteJid: jid,
      id: msg.message.extendedTextMessage.contextInfo.stanzaId,
      participant: msg.message.extendedTextMessage.contextInfo.participant,
    },
  }

  let buffer
  try {
    buffer = await downloadMediaMessage(docMsg, 'buffer', {})
  } catch (e) {
    return sock.sendMessage(jid, { text: `No pude descargar el .txt: ${e.message}` }, { quoted: msg })
  }

  const filePath = path.join(process.cwd(), `canciones-${msg.key.id}.txt`)
  await fs.writeFile(filePath, buffer)

  const lines = buffer.toString('utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (!lines.length) {
    return sock.sendMessage(jid, { text: 'El archivo está vacío.' }, { quoted: msg })
  }

  await sock.sendMessage(jid, { react: { text: '⏳️', key: msg.key } })
  await sock.sendMessage(jid, {
    text: `Iniciando lote de ${lines.length} canciones (${CONCURRENCY} por tanda). Esto puede tardar.`
  }, { quoted: msg })

  const errores = []
  let enviadas = 0

  async function processOne(query) {
    try {
      const search = await searchSpotsaver(query)
      const track = search.items?.[0]
      if (!track) {
        errores.push({ nombre: query, motivo: 'No encontrada' })
        return
      }

      const mp3 = await getSpotsaverMp3(track)
      const head = await fetch(mp3.downloadUrl, { method: 'HEAD', signal: AbortSignal.timeout(15000) }).catch(() => null)
      const size = Number(head?.headers?.get('content-length') || 0)
      if (size > MAX_AUDIO_BYTES) {
        errores.push({ nombre: query, motivo: 'Archivo demasiado grande' })
        return
      }

      const fileName = cleanFileName(mp3.filename || `${track.title || track.name || 'audio'}.mp3`)
      const finalName = fileName.toLowerCase().endsWith('.mp3') ? fileName : `${fileName}.mp3`

      await sock.sendMessage(jid, {
        document: { url: mp3.downloadUrl },
        fileName: finalName,
        mimetype: 'audio/mpeg'
      }, { quoted: msg })

      enviadas++
    } catch (err) {
      errores.push({ nombre: query, motivo: err.message || 'Error desconocido' })
    }
  }

  for (let i = 0; i < lines.length; i += CONCURRENCY) {
    const batch = lines.slice(i, i + CONCURRENCY)
    await Promise.all(batch.map(processOne))
    if (i + CONCURRENCY < lines.length) await sleep(PAUSE_BETWEEN)
  }

  await sock.sendMessage(jid, { react: { text: '🟢', key: msg.key } })

  let report = `Lote terminado.\nEnviadas: ${enviadas}\nFallidas: ${errores.length}`
  if (errores.length) {
    report += '\n\nFallaron:\n' + errores.map(e => `- ${e.nombre}: ${e.motivo}`).join('\n')
  }

  await sock.sendMessage(jid, { text: report }, { quoted: msg })

  try { await fs.unlink(filePath) } catch {}
}