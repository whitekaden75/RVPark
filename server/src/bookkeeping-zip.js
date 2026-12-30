import { deflateRawSync } from 'node:zlib';

const table = Array.from({ length: 256 }, (_, value) => { for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index++) crc = table[(crc ^ buffer[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Writes one file at a time, so a year of receipts never has to fit in memory.
export class ZipWriter {
  constructor(write, date = new Date()) {
    this.write = write; this.entries = []; this.offset = 0; this.names = new Set();
    this.time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
    this.day = (Math.max(0, date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  }
  async add(name, content, { compress = false } = {}) {
    if (this.names.has(name)) throw new Error(`Duplicate file in package: ${name}`);
    this.names.add(name);
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content), filename = Buffer.from(name, 'utf8');
    const body = compress ? deflateRawSync(data) : data;
    if (this.entries.length >= 65000 || this.offset + body.length > 0xf0000000) throw new Error('This package is too large. Choose a shorter period.');
    const info = Buffer.alloc(26);
    info.writeUInt16LE(20, 0); info.writeUInt16LE(0x0800, 2); info.writeUInt16LE(compress ? 8 : 0, 4);
    info.writeUInt16LE(this.time, 6); info.writeUInt16LE(this.day, 8); info.writeUInt32LE(crc32(data), 10);
    info.writeUInt32LE(body.length, 14); info.writeUInt32LE(data.length, 18); info.writeUInt16LE(filename.length, 22);
    this.entries.push({ info, filename, offset: this.offset });
    const header = Buffer.concat([Buffer.from('504b0304', 'hex'), info, filename]);
    this.offset += header.length + body.length;
    await this.write(header); if (body.length) await this.write(body);
  }
  async finish() {
    const start = this.offset;
    for (const { info, filename, offset } of this.entries) {
      const tail = Buffer.alloc(14); tail.writeUInt32LE(offset, 10);
      const record = Buffer.concat([Buffer.from('504b01021400', 'hex'), info, tail, filename]);
      this.offset += record.length; await this.write(record);
    }
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8); end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.offset - start, 12); end.writeUInt32LE(start, 16);
    await this.write(end);
  }
}
