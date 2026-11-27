// MSP v2 framing, shared by the configurator and the simulated FC.
//   '$' 'X' <dir> <flag:u8> <cmd:u16le> <size:u16le> <payload...> <crc8-dvb-s2>
// The CRC covers flag..payload. dir is '<' (to FC), '>' (from FC) or '!' (error).

export const DIR_TO_FC = 0x3c;
export const DIR_FROM_FC = 0x3e;
export const DIR_ERROR = 0x21;
export const MAX_PAYLOAD = 16384;

export function crc8(crc, byte) {
  crc ^= byte;
  for (let i = 0; i < 8; i++) crc = crc & 0x80 ? ((crc << 1) ^ 0xd5) & 0xff : (crc << 1) & 0xff;
  return crc;
}

export function encodeFrame(cmd, payload = EMPTY, dir = DIR_TO_FC) {
  const len = payload.length;
  const out = new Uint8Array(9 + len);
  out[0] = 0x24;
  out[1] = 0x58;
  out[2] = dir;
  out[3] = 0;
  out[4] = cmd & 0xff;
  out[5] = (cmd >> 8) & 0xff;
  out[6] = len & 0xff;
  out[7] = (len >> 8) & 0xff;
  out.set(payload, 8);
  let c = 0;
  for (let i = 3; i < 8 + len; i++) c = crc8(c, out[i]);
  out[8 + len] = c;
  return out;
}

export class FrameParser {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.state = 0;
    this.frames = 0;
    this.errors = 0;
  }

  push(bytes) {
    for (let i = 0; i < bytes.length; i++) this.#byte(bytes[i]);
  }

  #byte(b) {
    switch (this.state) {
      case 0:
        if (b === 0x24) this.state = 1;
        break;
      case 1:
        this.state = b === 0x58 ? 2 : 0;
        break;
      case 2:
        if (b === DIR_TO_FC || b === DIR_FROM_FC || b === DIR_ERROR) {
          this.dir = b;
          this.state = 3;
        } else this.state = 0;
        break;
      case 3:
        this.crc = crc8(0, b);
        this.state = 4;
        break;
      case 4:
        this.cmd = b;
        this.crc = crc8(this.crc, b);
        this.state = 5;
        break;
      case 5:
        this.cmd |= b << 8;
        this.crc = crc8(this.crc, b);
        this.state = 6;
        break;
      case 6:
        this.len = b;
        this.crc = crc8(this.crc, b);
        this.state = 7;
        break;
      case 7:
        this.len |= b << 8;
        this.crc = crc8(this.crc, b);
        if (this.len > MAX_PAYLOAD) {
          this.errors++;
          this.state = 0;
          break;
        }
        this.buf = new Uint8Array(this.len);
        this.pos = 0;
        this.state = this.len ? 8 : 9;
        break;
      case 8:
        this.buf[this.pos++] = b;
        this.crc = crc8(this.crc, b);
        if (this.pos === this.len) this.state = 9;
        break;
      case 9:
        if (b === this.crc) {
          this.frames++;
          this.onFrame({ dir: this.dir, cmd: this.cmd, payload: this.buf });
        } else this.errors++;
        this.state = 0;
        break;
    }
  }
}

const EMPTY = new Uint8Array(0);
const te = new TextEncoder();
const td = new TextDecoder();

export const encodeText = (s) => te.encode(s);
export const decodeText = (b) => td.decode(b);
export const encodeJSON = (o) => te.encode(JSON.stringify(o));
export const decodeJSON = (b) => (b.length ? JSON.parse(td.decode(b)) : null);
