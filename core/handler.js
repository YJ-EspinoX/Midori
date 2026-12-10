import { detectMedia } from '../utils/media.js'
import { createSticker } from '../utils/sticker.js'
import { stickerQueue } from './queue.js'
import { getStats, updateStats } from '../utils/db.js'

const startTime = Date.now()

export async function handleMessage(sock, msg) {
    if (!msg.message || msg.key.fromMe) return

    const from = msg.key.remoteJid
    
    // 1. Comando "Midori"
    const text = msg.message.conversation || msg.message.extendedTextMessage?.text || ''
    if (text.trim().toLowerCase() === 'midori') {
        const ms = Date.now() - startTime
        const h = Math.floor(ms / 3600000)
        const m = Math.floor(ms / 60000) % 60
        
        // Obtenemos las estadísticas globales
        const stats = await getStats()
        
                const report = `🌸 *Hola.* Llevo en línea ${h > 0 ? `${h}h ` : ''}${m}m.\n\n` +
                       `🌷 *Solicitudes de stickers:*\n` +
                       `🟢 *Completadas:* » ${stats.success}\n` +
                       `🔴 *Con errores:* » ${stats.errors}\n` +
                       `🌸 *Totales:* » ${stats.total}`

        return sock.sendMessage(from, { text: report }, { quoted: msg })
    }

    // 2. Detectar multimedia
    const media = detectMedia(msg)
    if (media) {
        let emojiIndex = 0
        const loadingEmojis = ['⌛️', '⏳️']
        
        const loadingInterval = setInterval(() => {
            sock.sendMessage(from, { react: { text: loadingEmojis[emojiIndex], key: msg.key } }).catch(() => {})
            emojiIndex = (emojiIndex + 1) % loadingEmojis.length
        }, 1200)

        try {
            await sock.sendMessage(from, { react: { text: loadingEmojis[0], key: msg.key } })

            // Procesamos
            const stickerBuffer = await stickerQueue.add(() => createSticker(sock, msg, from))

            clearInterval(loadingInterval)
            
            // Si todo salió bien, actualizamos la DB
            await updateStats('success')
            await sock.sendMessage(from, { react: { text: '🟢', key: msg.key } })
            
            if (stickerBuffer) {
                await sock.sendMessage(from, { sticker: stickerBuffer }, { quoted: msg })
            }

        } catch (error) {
            clearInterval(loadingInterval)
            console.error(`[Midori Error] ${error.message}`)
            
            // Si hubo un error, actualizamos la DB
            await updateStats('error')
            await sock.sendMessage(from, { react: { text: '🔴', key: msg.key } })
        }
    }
}