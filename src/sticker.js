import { downloadMediaMessage, downloadContentFromMessage } from '@itsmelody/baileys'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import webp from 'node-webpmux'
import ffmpegStatic from 'ffmpeg-static'
import { crearCarpeta, borrarCarpeta } from './cleanup.js'

const execFileAsync = promisify(execFile)

const ffmpegPath = ffmpegStatic || (() => {
  try { return execFileSync('which', ['ffmpeg']).toString().trim() || null } catch { return null }
})()

const MAX_SECONDS = 20
const MAX_SIZE = 1000 * 1024
const MAX_AUDIO_SIZE = 950 * 1024
const DESCRIPCION = '𝑀𝑖𝑑𝑜𝑟𝑖'
const AUTOR = '𝐻𝑎𝑛𝑎'

function tooBig() {
  const e = new Error('TOO_BIG'); e.code = 'TOO_BIG'; return e
}

function audioTooBig() {
  const e = new Error('AUDIO_TOO_BIG'); e.code = 'AUDIO_TOO_BIG'; return e
}

function ff(args, timeout = 180000) {
  return execFileAsync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', ...args], { timeout })
}

async function withTempDir(fn) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'midori-'))
  try { return await fn(dir) }
  finally { await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}) }
}

function desenvolver(inner) {
  if (!inner) return inner
  if (inner.ephemeralMessage?.message) return desenvolver(inner.ephemeralMessage.message)
  if (inner.viewOnceMessage?.message) return desenvolver(inner.viewOnceMessage.message)
  if (inner.viewOnceMessageV2?.message) return desenvolver(inner.viewOnceMessageV2.message)
  if (inner.viewOnceMessageV2Extension?.message) return desenvolver(inner.viewOnceMessageV2Extension.message)
  if (inner.documentWithCaptionMessage?.message) return desenvolver(inner.documentWithCaptionMessage.message)
  return inner
}

export function detectMedia(msg) {
  const inner = desenvolver(msg?.message || msg)
  if (!inner) return null
  if (inner.imageMessage) return { kind: 'image', inner }
  if (inner.videoMessage) return { kind: 'video', inner }
  if (inner.audioMessage) return { kind: 'audio', inner }
  const doc = inner.documentMessage
  if (doc && /^audio\//.test(String(doc.mimetype || '').toLowerCase()))
    return { kind: 'audio', inner }
  return null
}

export async function safeDownload(node) {
  try {
    return await downloadMediaMessage(node, 'buffer', {})
  } catch (e) {
    return await downloadMediaMessage({ message: node.message, key: node.key }, 'buffer', {})
  }
}

async function descargarAudio(media, node) {
  let buf = null
  if (node) {
    try { buf = await downloadMediaMessage(node, 'buffer', {}) } catch {}
  }
  if (!buf) {
    const tipo = media?.audioMessage ? 'audio' : media?.documentMessage ? 'document' : 'audio'
    const stream = await downloadContentFromMessage(media, tipo)
    const chunks = []
    for await (const c of stream) chunks.push(c)
    buf = Buffer.concat(chunks)
  }
  return buf
}

async function probeDuration(buffer) {
  return await withTempDir(async (dir) => {
    const input = path.join(dir, 'probe.bin')
    await fs.promises.writeFile(input, buffer)
    let log = ''
    try { await execFileAsync(ffmpegPath, ['-hide_banner', '-i', input]) }
    catch (err) { log = String(err.stderr || '') }
    const m = log.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
    if (!m) return 0
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
  })
}

async function tieneAudio(input) {
  let log = ''
  try { await execFileAsync(ffmpegPath, ['-hide_banner', '-i', input]) }
  catch (err) { log = String(err.stderr || '') }
  return /Stream #\d+:\d+.*Audio:/i.test(log)
}

function planFor(seconds) {
  const dur = Math.min(seconds || MAX_SECONDS, MAX_SECONDS)
  if (dur > 15) return { fps: 10, quality: 70, side: 512 }
  if (dur > 10) return { fps: 15, quality: 80, side: 512 }
  return { fps: 20, quality: 90, side: 512 }
}

async function imageToWebp(buffer) {
  const { Sticker } = await import('wa-sticker-formatter')
  const s = new Sticker(buffer, { pack: '', author: '', type: 'full', quality: 100 })
  const out = await s.toBuffer()
  if (out.length > MAX_SIZE) throw tooBig()
  return out
}

async function videoToWebp(buffer) {
  const seconds = await probeDuration(buffer)
  const plan = planFor(seconds)

  return await withTempDir(async (dir) => {
    const input = path.join(dir, 'in.mp4')
    const output = path.join(dir, 'out.webp')
    await fs.promises.writeFile(input, buffer)

    const encode = async (side, fps, quality) => {
      await ff([
        '-y', '-i', input,
        '-t', String(MAX_SECONDS),
        '-an',
        '-vf', `fps=${fps},scale=${side}:${side}:force_original_aspect_ratio=decrease`,
        '-loop', '0',
        '-c:v', 'libwebp',
        '-quality', String(quality),
        '-compression_level', '6',
        '-preset', 'picture',
        output,
      ])
      return await fs.promises.readFile(output)
    }

    let out = await encode(plan.side, plan.fps, plan.quality)
    if (out.length <= MAX_SIZE) return out

    for (const q of [plan.quality - 15, plan.quality - 30, plan.quality - 45, 25, 15]) {
      if (q < 10) continue
      out = await encode(plan.side, plan.fps, q)
      if (out.length <= MAX_SIZE) return out
    }
    for (const side of [448, 384, 320, 256]) {
      for (const q of [50, 35, 20]) {
        out = await encode(side, plan.fps, q)
        if (out.length <= MAX_SIZE) return out
      }
    }
    for (const fps of [plan.fps - 5, 10, 8]) {
      if (fps < 6) continue
      out = await encode(320, fps, 30)
      if (out.length <= MAX_SIZE) return out
    }
    throw tooBig()
  })
}

async function encodeAudio(input, output, dur, bitrate) {
  await ff([
    '-y', '-i', input,
    '-vn',
    '-t', String(dur),
    '-c:a', 'libopus',
    '-b:a', bitrate,
    '-ar', '48000',
    '-ac', '1',
    '-avoid_negative_ts', 'make_zero',
    output,
  ])
  return await fs.promises.readFile(output)
}

export async function audioFromVideo(buffer, seconds) {
  const dur = Math.max(1, Math.min(seconds || MAX_SECONDS, MAX_SECONDS))
  return await withTempDir(async (dir) => {
    const input = path.join(dir, 'in.mp4')
    const output = path.join(dir, 'out.ogg')
    await fs.promises.writeFile(input, buffer)

    let out = await encodeAudio(input, output, dur, '64k')
    if (out.length <= MAX_AUDIO_SIZE) return out

    for (const br of ['48k', '40k', '32k', '24k', '16k']) {
      out = await encodeAudio(input, output, dur, br)
      if (out.length <= MAX_AUDIO_SIZE) return out
    }

    const half = Math.max(1, Math.floor(dur / 2))
    out = await encodeAudio(input, output, half, '32k')
    if (out.length <= MAX_AUDIO_SIZE) return out

    throw audioTooBig()
  })
}

export async function audioToOgg(buffer, seconds) {
  const dur = Math.max(1, Math.min(seconds || MAX_SECONDS, MAX_SECONDS))
  return await withTempDir(async (dir) => {
    const input = path.join(dir, 'in.bin')
    const output = path.join(dir, 'out.ogg')
    await fs.promises.writeFile(input, buffer)

    let out = await encodeAudio(input, output, dur, '64k')
    if (out.length <= MAX_AUDIO_SIZE) return out

    for (const br of ['48k', '40k', '32k', '24k', '16k']) {
      out = await encodeAudio(input, output, dur, br)
      if (out.length <= MAX_AUDIO_SIZE) return out
    }

    throw audioTooBig()
  })
}

export async function ponerAutor(buffer) {
  try {
    const img = new webp.Image()
    await img.load(buffer)
    const json = {
      'sticker-pack-id': `midori-${Date.now()}`,
      'sticker-pack-name': DESCRIPCION,
      'sticker-pack-publisher': AUTOR,
      emojis: [],
    }
    const header = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57,
      0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
    ])
    const jsonBuf = Buffer.from(JSON.stringify(json), 'utf-8')
    const exif = Buffer.concat([header, jsonBuf])
    exif.writeUIntLE(jsonBuf.length, 14, 4)
    img.exif = exif
    return await img.save(null)
  } catch { return buffer }
}

export async function procesarMedia(id, media, msgOriginal) {
  const dir = crearCarpeta(id)
  try {
    if (media.kind === 'image') {
      const buf = await safeDownload(msgOriginal)
      const base = await imageToWebp(buf)
      const final = await ponerAutor(base)
      return { kind: 'sticker', buffer: final, animated: false }
    }

    if (media.kind === 'video') {
      const buf = await safeDownload(msgOriginal)
      const input = path.join(dir, 'in.mp4')
      await fs.promises.writeFile(input, buf)

      const segundos = Math.min((await probeDuration(buf)) || MAX_SECONDS, MAX_SECONDS)
      const conAudio = await tieneAudio(input)

      const base = await videoToWebp(buf)
      const final = await ponerAutor(base)

      if (conAudio) {
        const audio = await audioFromVideo(buf, segundos)
        return {
          kind: 'sound-sticker',
          sticker: final,
          audio,
          seconds: Math.ceil(segundos),
          animated: true,
        }
      }

      return { kind: 'sticker', buffer: final, animated: true }
    }

    if (media.kind === 'audio') {
      const buf = await descargarAudio(media.inner, msgOriginal)
      const secs = media.inner.seconds
        ? Math.min(media.inner.seconds, MAX_SECONDS)
        : Math.min((await probeDuration(buf)) || 1, MAX_SECONDS)
      const audio = await audioToOgg(buf, secs)
      return { kind: 'audio', buffer: audio, seconds: Math.ceil(secs) }
    }
  } finally {
    borrarCarpeta(id)
  }
}