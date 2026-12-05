/**
 * Image dimensions from raw bytes, read from the file headers
 * only (PNG IHDR, GIF logical screen, JPEG SOF segments, WebP
 * VP8/VP8L/VP8X chunks). Used by the club emote upload route to
 * enforce the square 128 by 128 rule server-side without any
 * image dependency. Returns null for anything unrecognized or
 * truncated.
 */
export interface ImageSize {
  width: number;
  height: number;
  format: 'png' | 'gif' | 'jpeg' | 'webp';
}

function u16be(b: Uint8Array, o: number): number {
  return (b[o] << 8) | b[o + 1];
}
function u16le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}
function u24le(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
}
function u32be(b: Uint8Array, o: number): number {
  return b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
}

export function imageSize(bytes: Uint8Array): ImageSize | null {
  try {
    // PNG: 8 byte signature, then IHDR with width/height at 16/20.
    if (
      bytes.length >= 24 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    ) {
      return { width: u32be(bytes, 16), height: u32be(bytes, 20), format: 'png' };
    }
    // GIF: 'GIF8' header, logical screen size at 6/8 little endian.
    if (
      bytes.length >= 10 &&
      bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    ) {
      return { width: u16le(bytes, 6), height: u16le(bytes, 8), format: 'gif' };
    }
    // WebP: RIFF....WEBP then a VP8 chunk.
    if (
      bytes.length >= 30 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
      if (chunk === 'VP8X') {
        return {
          width: u24le(bytes, 24) + 1,
          height: u24le(bytes, 27) + 1,
          format: 'webp',
        };
      }
      if (chunk === 'VP8L') {
        const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width, height, format: 'webp' };
      }
      if (chunk === 'VP8 ') {
        return {
          width: u16le(bytes, 26) & 0x3fff,
          height: u16le(bytes, 28) & 0x3fff,
          format: 'webp',
        };
      }
      return null;
    }
    // JPEG: walk the segments to a Start Of Frame marker.
    if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let o = 2;
      while (o + 9 < bytes.length) {
        if (bytes[o] !== 0xff) return null;
        const marker = bytes[o + 1];
        // SOF0..SOF15 except DHT (C4), JPG (C8), DAC (CC).
        if (
          marker >= 0xc0 && marker <= 0xcf &&
          marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
        ) {
          return {
            width: u16be(bytes, o + 7),
            height: u16be(bytes, o + 5),
            format: 'jpeg',
          };
        }
        const len = u16be(bytes, o + 2);
        if (len < 2) return null;
        o += 2 + len;
      }
      return null;
    }
    return null;
  } catch {
    return null;
  }
}
