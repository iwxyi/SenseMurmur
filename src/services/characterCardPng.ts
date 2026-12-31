// Tavern cards store UTF-8 JSON as base64 in PNG tEXt chunks.
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let n = index;
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  return n;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function isPng(bytes: Uint8Array) {
  return signature.every((byte, index) => bytes[index] === byte);
}

function cardChunk(key: string, card: unknown) {
  const json = encoder.encode(JSON.stringify(card));
  const pieces: string[] = [];
  // Multiples of three avoid padding except on the last piece.
  for (let i = 0; i < json.length; i += 24576) pieces.push(btoa(String.fromCharCode(...json.subarray(i, i + 24576))));
  const data = encoder.encode(key + '\0' + pieces.join(''));
  const result = new Uint8Array(data.length + 12);
  const view = new DataView(result.buffer);
  view.setUint32(0, data.length);
  result.set(encoder.encode('tEXt'), 4);
  result.set(data, 8);
  view.setUint32(result.length - 4, crc32(result.subarray(4, -4)));
  return result;
}

export function embedCharacterCard(cover: Uint8Array<ArrayBuffer>, v3: unknown, v2: unknown) {
  if (!isPng(cover) || decoder.decode(cover.subarray(-8, -4)) !== 'IEND') throw new Error('无法生成角色卡封面');
  return new Blob([cover.subarray(0, -12), cardChunk('chara', v2), cardChunk('ccv3', v3), cover.subarray(-12)], { type: 'image/png' });
}

export function readCharacterPng(bytes: Uint8Array<ArrayBuffer>) {
  if (!isPng(bytes)) throw new Error('请选择 PNG 角色卡');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const cover = [bytes.subarray(0, 8)];
  let v3: Uint8Array | undefined;
  let v2: Uint8Array | undefined;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const end = offset + 12 + view.getUint32(offset);
    if (end > bytes.length) break;
    const type = decoder.decode(bytes.subarray(offset + 4, offset + 8));
    const data = bytes.subarray(offset + 8, end - 4);
    if (type === 'tEXt') {
      const separator = data.indexOf(0);
      if (separator === 4 || separator === 5) {
        const key = decoder.decode(data.subarray(0, separator)).toLowerCase();
        if (key === 'ccv3' || key === 'chara') {
          if (crc32(bytes.subarray(offset + 4, end - 4)) !== view.getUint32(end - 4)) throw new Error('角色卡数据已损坏');
          if (key === 'ccv3') v3 = data.subarray(separator + 1);
          else v2 = data.subarray(separator + 1);
        }
      }
    } else if (type !== 'iTXt' && type !== 'zTXt') cover.push(bytes.subarray(offset, end));
    if (type === 'IEND') {
      const encoded = v3 ?? v2;
      if (!encoded) throw new Error('图片中没有角色卡数据，请使用未经压缩的原始 PNG 文件');
      const binary = atob(decoder.decode(encoded).trim());
      const json = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) json[i] = binary.charCodeAt(i);
      return { card: JSON.parse(decoder.decode(json)) as unknown, cover: new Blob(cover, { type: 'image/png' }) };
    }
    offset = end;
  }
  throw new Error('角色卡图片不完整');
}
