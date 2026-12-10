export function detectMedia(msg) {
    if (!msg.message) return null
    
    const m = msg.message.imageMessage || msg.message.videoMessage
    if (!m) return null

    return {
        isVideo: !!msg.message.videoMessage,
        mimetype: m.mimetype,
        msg: msg // Pasamos el mensaje completo para descargarlo luego
    }
}