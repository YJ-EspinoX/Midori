import { downloadMediaMessage } from '@itsmelody/baileys'
import { Sticker } from 'wa-sticker-formatter'
import webp from 'node-webpmux'
import fs from 'fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import os from 'node:os'
import ffmpegPath from 'ffmpeg-static'
import { sendSoundSticker } from '../src/libraries/sound-sticker.js' // <-- Usamos la librería oficial
import settings from '../settings.js'

const execFileAsync = promisify(execFile)

const MAX_TOTAL_SIZE = 500 * 1024 

const INTENTOS = [
  [15, 80, 512],
  [15, 60, 512],
  [12, 50, 512],
  [10, 40, 384],
  [8, 35, 384],
  [8, 25, 320],
  [6, 15, 320]
]

function ff(args, timeout = 120000) {
  return execFileAsync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', ...args], { timeout })
}

async function withTempDir(fn) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'midori-sticker-'))
  try {
    return await fn(dir)
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function addExif(buffer, author) {
  try {
    const img = new webp.Image()
    await img.load(buffer)
    const json = {
      'sticker-pack-id': `midori-${Date.now()}`,
      'sticker-pack-name': '',
      'sticker-pack-publisher': author,
      emojis: []
    }
    const header = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
      0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00
    ])
    const jsonBuf = Buffer.from(JSON.stringify(json), 'utf-8')
    const exif = Buffer.concat([header, jsonBuf])
    exif.writeUIntLE(jsonBuf.length, 14, 4)
    img.exif = exif
    return await img.save(null)
  } catch (err) {
    return buffer
  }
}

// Extrae el audio del video original
async function extractAudio(buffer) {
  return await withTempDir(async (dir) => {
    const input = path.join(dir, 'input.bin')
    const out = path.join(dir, 'audio.opus')
    await fs.promises.writeFile(input, buffer)
    await ff([
      '-y', '-i', input, '-vn', '-t', String(settings.maxSeconds),
      '-c:a', 'libopus', '-b:a', '32k', '-ar', '48000', '-ac', '1', 
      '-avoid_negative_ts', 'make_zero',
      '-application', 'voip', out
    ])
    return await fs.promises.readFile(out)
  })
}

// Convierte el video a webp animado
async function videoToWebp(buffer, maxSize) {
  return await withTempDir(async (dir) => {
    const input = path.join(dir, 'in.mp4')
    const output = path.join(dir, 'out.webp')
    await fs.promises.writeFile(input, buffer)

    for (const [fps, quality, side] of INTENTOS) {
      const filter =
        `fps=${fps},scale=${side}:${side}:force_original_aspect_ratio=increase,` +
        `crop=${side}:${side}`

      await ff([
        '-y', '-t', String(settings.maxSeconds), '-i', input,
        '-an', '-vf', filter,
        '-loop', '0',
        '-c:v', 'libwebp',
        '-lossless', '0',
        '-quality', String(quality),
        '-compression_level', '6',
        '-preset', 'picture',
        output
      ])

      let out = await fs.promises.readFile(output)
      if (out.length <= maxSize) return out
    }
    throw new Error('TOO_BIG')
  })
}

// Función principal
export async function createSticker(sock, msg, from) {
  const author = msg.pushName || 'Midori'
  
  let buffer
  try {
    buffer = await downloadMediaMessage(msg, 'buffer', {})
  } catch (err) {
    buffer = await downloadMediaMessage(
      { message: msg.message, key: msg.key }, 
      'buffer', 
      {}, 
      { logger: console, reuploadRequest: sock.updateMediaMessage }
    )
  }

  const isVideo = !!msg.message.videoMessage

  if (isVideo) {
    // 1. Extraemos el audio del video
    let audioBuf = null;
    try {
        audioBuf = await extractAudio(buffer)
    } catch (e) {
        // Si el video no tiene audio, seguimos
    }

    // 2. Calculamos espacio y creamos el WebP
    const maxWebpSize = MAX_TOTAL_SIZE - (audioBuf ? audioBuf.length : 0) - (15 * 1024)
    const webpBuf = await addExif(await videoToWebp(buffer, maxWebpSize), author)

    // 3. Si tenía audio, usamos la librería oficial para enviarlo
    if (audioBuf) {
        const durationMs = settings.maxSeconds * 1000
        await sendSoundSticker(sock, from, {
            sticker: webpBuf,
            audio: audioBuf,
            durationMs,
            isAnimated: true,
            quoted: msg
        })
        return null; // Ya lo enviamos, no necesitamos devolver nada
    }
    
    // Si no tiene audio, solo devolvemos el WebP para enviarlo normal
    return webpBuf;
  } else {
    const sticker = new Sticker(buffer, { pack: '', author, type: 'full', quality: 70 })
    return await sticker.toBuffer()
  }
}