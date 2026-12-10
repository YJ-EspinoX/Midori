import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} from '@itsmelody/baileys'
import pino from 'pino'
import fs from 'fs'
import { handleMessage } from './core/handler.js'
import qrcode from 'qrcode-terminal'

// Variables para controlar la reconexión
let intentos = 0
const BACKOFF_BASE = 3000
const BACKOFF_MAX = 60000

async function startBot() {
  const sessionDir = 'session'
  const hasSession = fs.existsSync(`./${sessionDir}/creds.json`)

  console.log(hasSession ? '🌸 Iniciando Midori con sesión guardada...' : '🌸 Sin sesión, generando código QR...')

  const { state, saveCreds } = await useMultiFileAuthState(sessionDir)
  const { version } = await fetchLatestBaileysVersion()

  const sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome'),
    auth: state,
    syncFullHistory: false,
    downloadHistory: false,
    markOnlineOnConnect: true
  })

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update

    // Mostrar QR cuando llegue
    if (qr) {
      console.log('\n📸 Escanea este código QR:')
      qrcode.generate(qr, { small: true })
      console.log('\nWhatsApp > Dispositivos vinculados > Vincular dispositivo\n')
    }

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode
      
      if (code === DisconnectReason.loggedOut) {
        console.log('❌ Sesión cerrada. Elimina la carpeta "session" y vuelve a iniciar.')
        return
      }

      // Backoff exponencial para reconectar
      const tiempo = Math.min(BACKOFF_BASE * Math.pow(2, intentos), BACKOFF_MAX)
      intentos++
      
      console.log(`⚠️ Conexión cerrada (Código: ${code}). Reconectando en ${Math.round(tiempo / 1000)}s...`)
      setTimeout(startBot, tiempo)
    }

    if (connection === 'open') {
      intentos = 0 // Reiniciar contador al conectar
      console.log('🌸 Midori está en línea y lista para crear stickers.')
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return
    for (const msg of messages) {
      if (!msg.message || !msg.key?.id) continue
      const from = msg.key.remoteJid
      
      // Ignorar estados y broadcasts
      if (!from || from.includes('@broadcast') || from.includes('status')) continue

      // Ignorar mensajes viejos (más de 15 segundos)
      const now = Date.now() / 1000
      if (now - (msg.messageTimestamp || 0) > 15) continue

      // Pasar al manejador
      handleMessage(sock, msg).catch(err => {
        console.error('[Midori Error en mensaje]:', err.message)
      })
    }
  })

  return sock
}

startBot()