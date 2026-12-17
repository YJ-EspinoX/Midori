import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} from '@itsmelody/baileys'
import pino from 'pino'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { logger } from './logger.js'

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sesiones')

async function mostrarQR(qr) {
  try {
    const { default: qrcode } = await import('qrcode-terminal')
    process.stdout.write('\n')
    qrcode.generate(qr, { small: true })
    process.stdout.write('\n  Escanéalo desde WhatsApp → Dispositivos vinculados.\n\n')
  } catch {
    logger.error('Falta qrcode-terminal: npm install qrcode-terminal')
  }
}

function nombreDisconnect(code) {
  const n = {
    [DisconnectReason.badSession]: 'badSession',
    [DisconnectReason.connectionClosed]: 'connectionClosed',
    [DisconnectReason.connectionLost]: 'connectionLost',
    [DisconnectReason.connectionReplaced]: 'connectionReplaced',
    [DisconnectReason.loggedOut]: 'loggedOut',
    [DisconnectReason.restartRequired]: 'restartRequired',
    [DisconnectReason.timedOut]: 'timedOut',
    [DisconnectReason.multideviceMismatch]: 'multideviceMismatch',
    [DisconnectReason.forbidden]: 'forbidden',
    [DisconnectReason.unavailableService]: 'unavailableService',
  }
  return n[code] || `desconocido (${code})`
}

let intentos = 0
const BACKOFF_BASE = 3000
const BACKOFF_MAX = 60000
function backoff() {
  const t = Math.min(BACKOFF_BASE * Math.pow(2, intentos), BACKOFF_MAX)
  intentos++
  return t
}
function resetBackoff() { intentos = 0 }

export let conectado = false
export let sockActual = null

export async function connect(onMessage) {
  const hasSession = fs.existsSync(path.join(DIR, 'creds.json'))
  logger.info(hasSession ? 'Sesión encontrada' : 'Sin sesión, iniciando vinculación por QR...')

  const { state, saveCreds } = await useMultiFileAuthState(DIR)
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome'),
    auth: state,
    syncFullHistory: false,
    downloadHistory: false,
    markOnlineOnConnect: true,
    getMessage: async () => undefined,
  })

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) await mostrarQR(qr)

    if (connection === 'close') {
      conectado = false
      sockActual = null
      const code = lastDisconnect?.error?.output?.statusCode
      logger.error(`Desconectado — ${code} (${nombreDisconnect(code)})`)

      if (code === DisconnectReason.loggedOut) {
        logger.error('Sesión cerrada. Borra /sesiones y re-escanea.')
        resetBackoff()
        return
      }

      const espera = backoff()
      logger.warn(`Reconectando en ${Math.round(espera / 1000)}s (intento ${intentos})`)
      setTimeout(() => connect(onMessage), espera)
    }

    if (connection === 'open') {
      conectado = true
      sockActual = sock
      resetBackoff()
      logger.info(`Midori conectado ✅ — ${sock.user.id.split(':')[0]}`)
    }
  })

  sock.ev.on('messages.upsert', onMessage)
  return sock
}