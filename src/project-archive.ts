export type StudioArchiveEntry = { path: string; data: Uint8Array }

const encoder = new TextEncoder()
const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let value = n
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1)
  crcTable[n] = value >>> 0
}
function crc32(data: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of data) crc = (crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)) >>> 0
  return (crc ^ 0xffffffff) >>> 0
}
function put16(view: DataView, offset: number, value: number) { view.setUint16(offset, value, true) }
function put32(view: DataView, offset: number, value: number) { view.setUint32(offset, value >>> 0, true) }

export function createStudioZip(entries: StudioArchiveEntry[]) {
  if (entries.length > 512) throw new Error('Studio archive contains too many files.')
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let localOffset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.path.replace(/\\/g, '/'))
    if (!name.length || name.length > 65535 || entry.data.byteLength > 0xffffffff) throw new Error('A Studio archive entry exceeds ZIP format limits.')
    const crc = crc32(entry.data)
    const local = new Uint8Array(30 + name.length + entry.data.length)
    const lv = new DataView(local.buffer)
    put32(lv, 0, 0x04034b50); put16(lv, 4, 20); put16(lv, 6, 0x0800); put16(lv, 8, 0)
    put16(lv, 10, 0); put16(lv, 12, 0); put32(lv, 14, crc); put32(lv, 18, entry.data.length); put32(lv, 22, entry.data.length)
    put16(lv, 26, name.length); put16(lv, 28, 0)
    local.set(name, 30); local.set(entry.data, 30 + name.length)
    localParts.push(local)

    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    put32(cv, 0, 0x02014b50); put16(cv, 4, 20); put16(cv, 6, 20); put16(cv, 8, 0x0800); put16(cv, 10, 0)
    put16(cv, 12, 0); put16(cv, 14, 0); put32(cv, 16, crc); put32(cv, 20, entry.data.length); put32(cv, 24, entry.data.length)
    put16(cv, 28, name.length); put16(cv, 30, 0); put16(cv, 32, 0); put16(cv, 34, 0); put16(cv, 36, 0)
    put32(cv, 38, 0); put32(cv, 42, localOffset)
    central.set(name, 46); centralParts.push(central)
    localOffset += local.length
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = new Uint8Array(22), ev = new DataView(end.buffer)
  put32(ev, 0, 0x06054b50); put16(ev, 4, 0); put16(ev, 6, 0); put16(ev, 8, entries.length); put16(ev, 10, entries.length)
  put32(ev, 12, centralSize); put32(ev, 16, localOffset); put16(ev, 20, 0)
  const parts = [...localParts, ...centralParts, end]\n  const total = parts.reduce((sum, part) => sum + part.length, 0)\n  const archive = new Uint8Array(total)\n  let offset = 0\n  for (const part of parts) { archive.set(part, offset); offset += part.length }\n  return new Blob([archive.buffer], { type: 'application/zip' })
}
