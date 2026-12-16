import pino from 'pino'

export const logger = pino({
  level: 'info',
  transport: {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: 'HH:MM:ss',
      ignore: 'pid,hostname',
      singleLine: true,
    },
  },
})

export function logPeticion(msg, media) {
  const from = msg.key.remoteJid?.split('@')[0] || '?'
  const tipo = media?.kind || '?'
  const tam = media?.inner?.fileLength
    ? `${(Number(media.inner.fileLength) / 1024).toFixed(0)} KB`
    : '?'
  logger.info(`[${from}]  ${tipo}  ${tam}`)
}

export function logStickerOk(msg, res, ms) {
  const from = msg.key.remoteJid?.split('@')[0] || '?'
  const kb = (res.buffer.length / 1024).toFixed(0)
  logger.info(`[${from}]  sticker ${kb} KB  ${ms} ms`)
}

export function logStickerErr(msg, e, ms) {
  const from = msg.key.remoteJid?.split('@')[0] || '?'
  logger.error(`[${from}]  ${e.message}  ${ms} ms`)
}