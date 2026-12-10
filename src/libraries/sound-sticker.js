/**
 * Stickers con sonido para WhatsApp (formato oficial Baileys: campo 134).
 *
 * Arma un StickerMessage que lleva un AudioMessage embebido (campo 26 del
 * StickerMessage, ausente en el proto de Baileys), envuelto en un
 * FutureProofMessage (campo 1 del Message) y anexado al Message padre como
 * campo 134. Tanto el stickerMessage como el wrapper de sonido van en el
 * Message de nivel superior para que WhatsApp lo reconozca como sticker con
 * audio.
 */
import {
  generateWAMessageFromContent,
  getMediaKeys,
  prepareWAMessageMedia,
  proto,
} from '@itsmelody/baileys';
import { createCipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';

const FIELD_STICKER = 26; // Message.stickerMessage
const FIELD_STICKER_AUDIO = 26; // StickerMessage.<audio>, ausente en el proto de Baileys
const FIELD_SOUND_WRAPPER = 134; // Message.<FutureProofMessage del sticker sonoro>
const FIELD_FUTURE_PROOF_MESSAGE = 1;
const SIDECAR_CHUNK = 64 * 1024;

export const SOUND_STICKER_BYTES = Symbol.for('bot-mystic.audiosticker.wrapper');

function varint(value) {
  const bytes = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    bytes.push(byte);
  } while (value);
  return Buffer.from(bytes);
}

function lengthField(field, payload) {
  return Buffer.concat([varint(field * 8 + 2), varint(payload.length), payload]);
}

export function buildSoundStickerWrapper(sticker, audio) {
  const stickerBytes = Buffer.concat([
    proto.Message.StickerMessage.encode(sticker).finish(),
    lengthField(FIELD_STICKER_AUDIO, proto.Message.AudioMessage.encode(audio).finish()),
  ]);
  const innerMessage = lengthField(FIELD_STICKER, stickerBytes);
  return lengthField(FIELD_FUTURE_PROOF_MESSAGE, innerMessage);
}

let encoderInstalled = false;
export function installSoundStickerEncoder() {
  if (encoderInstalled) return;
  const original = proto.Message.encode;
  const patched = function encode(message, writer) {
    const wrapper = message?.[SOUND_STICKER_BYTES];
    if (!wrapper) return original.call(proto.Message, message, writer);
    // Se codifica el mensaje CON stickerMessage incluido (campo 26) para que
    // WhatsApp lo reconozca como sticker, y se añade el campo 134 con el
    // wrapper que contiene el audio embebido.
    const out = original.call(proto.Message, message, writer);
    out.uint32(FIELD_SOUND_WRAPPER * 8 + 2).bytes(wrapper);
    return out;
  };
  proto.Message.encode = patched;
  encoderInstalled = true;
}

export async function createStreamingSidecar(audio, mediaKey, fileEncSha256) {
  const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), 'audio');
  if (!iv || !cipherKey || !macKey) throw new Error('No se pudieron derivar las claves del audio.');
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(audio), cipher.final()]);
  const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
  const hash = createHash('sha256').update(encrypted).update(mac).digest();
  if (hash.length !== fileEncSha256.length || !timingSafeEqual(hash, Buffer.from(fileEncSha256))) {
    throw new Error('El audio cifrado no coincide con lo enviado al servidor.');
  }
  const parts = [];
  for (let start = 0; start < encrypted.length; start += SIDECAR_CHUNK) {
    const previous = start === 0 ? iv : encrypted.subarray(start - 16, start);
    const chunk = encrypted.subarray(start, start + SIDECAR_CHUNK);
    parts.push(createHmac('sha256', macKey).update(previous).update(chunk).digest().subarray(0, 10));
  }
  return Buffer.concat(parts);
}

const uploadOptions = (socket) => ({ upload: socket.waUploadToServer, mediaUploadTimeoutMs: 60000 });

export async function uploadStickerAudio(socket, audio, seconds = 1) {
  const sound = await prepareWAMessageMedia(
    { audio, mimetype: 'audio/ogg; codecs=opus', seconds },
    uploadOptions(socket),
  );
  const audioMessage = sound?.audioMessage;
  if (!audioMessage?.mediaKey || !audioMessage.fileEncSha256) {
    throw new Error('Falló preparar el audio de la figurinha.');
  }
  audioMessage.streamingSidecar = await createStreamingSidecar(
    audio,
    audioMessage.mediaKey,
    audioMessage.fileEncSha256,
  );
  return audioMessage;
}

export async function sendSoundSticker(socket, jid, input) {
  if (!socket.user?.id) throw new Error('Socket aún no autenticado.');
  const safeSeconds = Math.max(1, Math.ceil(input.durationMs / 1000));
  const [visual, audioMessage] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: input.sticker, isAnimated: input.isAnimated !== false, width: 512, height: 512 },
      uploadOptions(socket),
    ),
    (input.uploadedAudio ?? Promise.reject(new Error('sin upload previo'))).catch(() =>
      uploadStickerAudio(socket, input.audio, safeSeconds),
    ),
  ]);
  if (!visual?.stickerMessage) throw new Error('Falló preparar las medias de la figurinha.');
  audioMessage.seconds = safeSeconds;

  const message = generateWAMessageFromContent(jid, visual, {
    userJid: socket.user.id,
    quoted: input.quoted,
  });
  const content = message.message;
  if (!content?.stickerMessage || !message.key.id) throw new Error('Falló armar el mensaje.');
  content.stickerMessage.isAnimated = input.isAnimated !== false;
  content[SOUND_STICKER_BYTES] = buildSoundStickerWrapper(content.stickerMessage, audioMessage);

  installSoundStickerEncoder();
  await socket.relayMessage(jid, content, { messageId: message.key.id });
  return message.key.id;
}
