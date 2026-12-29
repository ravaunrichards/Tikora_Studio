export type StudioMidiNote = {
  id: string
  pitch: number
  startBeat: number
  durationBeats: number
  velocity: number
  instrument: 'synth' | 'bass' | 'pluck' | 'drums'
}

export const STUDIO_DRUM_PITCHES = [
  { note: 51, label: 'Ride' },
  { note: 49, label: 'Crash' },
  { note: 46, label: 'Open hat' },
  { note: 42, label: 'Closed hat' },
  { note: 38, label: 'Snare' },
  { note: 36, label: 'Kick' },
] as const

export const STUDIO_PITCHES = [
  { note: 71, label: 'B4' }, { note: 70, label: 'A♯4' }, { note: 69, label: 'A4' },
  { note: 68, label: 'G♯4' }, { note: 67, label: 'G4' }, { note: 66, label: 'F♯4' },
  { note: 65, label: 'F4' }, { note: 64, label: 'E4' }, { note: 63, label: 'D♯4' },
  { note: 62, label: 'D4' }, { note: 61, label: 'C♯4' }, { note: 60, label: 'C4' },
] as const

function variableLength(value: number) {
  let buffer = value & 0x7f
  const bytes: number[] = []
  while ((value >>= 7) > 0) { buffer <<= 8; buffer |= ((value & 0x7f) | 0x80) }
  while (true) { bytes.push(buffer & 0xff); if (buffer & 0x80) buffer >>= 8; else break }
  return bytes
}
function ascii(value: string) { return Array.from(value).map(char => char.charCodeAt(0)) }
function u32(value: number) { return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255] }
function u16(value: number) { return [(value >>> 8) & 255, value & 255] }

export function exportStudioMidi(notes: StudioMidiNote[], bpm: number, name: string) {
  const ppq = 480
  const tempo = Math.round(60000000 / Math.max(30, Math.min(300, bpm)))
  const events: { tick: number; order: number; bytes: number[] }[] = [
    { tick: 0, order: -2, bytes: [0xff, 0x03, ...variableLength(name.length), ...ascii(name)] },
    { tick: 0, order: -1, bytes: [0xff, 0x51, 0x03, (tempo >>> 16) & 255, (tempo >>> 8) & 255, tempo & 255] },
    { tick: 0, order: 0, bytes: [0xc0, 0] },
  ]
  for (const note of notes) {
    const start = Math.max(0, Math.round(note.startBeat * ppq))
    const end = Math.max(start + 1, Math.round((note.startBeat + note.durationBeats) * ppq))
    const pitch = Math.max(0, Math.min(127, note.pitch))
    const velocity = Math.max(1, Math.min(127, Math.round(note.velocity * 127)))
    events.push({ tick: start, order: 2, bytes: [0x90, pitch, velocity] })
    events.push({ tick: end, order: 1, bytes: [0x80, pitch, 0] })
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order)
  let previous = 0
  const track: number[] = []
  for (const event of events) { track.push(...variableLength(event.tick - previous), ...event.bytes); previous = event.tick }
  track.push(0, 0xff, 0x2f, 0)
  const header = [...ascii('MThd'), ...u32(6), ...u16(0), ...u16(1), ...u16(ppq)]
  const body = [...ascii('MTrk'), ...u32(track.length), ...track]
  return new Blob([new Uint8Array([...header, ...body]).buffer], { type: 'audio/midi' })
}

export function scheduleStudioNote(
  context: BaseAudioContext,
  destination: AudioNode,
  note: StudioMidiNote,
  when: number,
  seconds: number,
) {
  const frequency = 440 * Math.pow(2, (note.pitch - 69) / 12)
  const gain = context.createGain()
  const velocity = Math.max(0.01, Math.min(1, note.velocity))
  const end = Math.max(when + 0.035, when + seconds * Math.max(0.08, note.durationBeats))
  gain.gain.setValueAtTime(0.0001, when)
  gain.gain.linearRampToValueAtTime(velocity * 0.22, when + 0.012)
  gain.gain.setValueAtTime(velocity * 0.22, Math.max(when + 0.013, end - 0.04))
  gain.gain.exponentialRampToValueAtTime(0.0001, end)
  gain.connect(destination)
  const oscillator = context.createOscillator()
  oscillator.type = note.instrument === 'bass' ? 'sawtooth' : note.instrument === 'pluck' ? 'triangle' : note.instrument === 'drums' ? 'sine' : 'sawtooth'
  oscillator.frequency.setValueAtTime(note.instrument === 'drums' && note.pitch === 36 ? 110 : frequency, when)
  if (note.instrument === 'drums' && note.pitch === 36) oscillator.frequency.exponentialRampToValueAtTime(42, end)
  if (note.instrument === 'drums' && note.pitch === 38) oscillator.frequency.setValueAtTime(180, when)
  if (note.instrument === 'drums' && note.pitch === 42) oscillator.frequency.setValueAtTime(9000, when)
  oscillator.connect(gain)
  oscillator.start(when)
  oscillator.stop(end + 0.01)
  oscillator.onended = () => { oscillator.disconnect(); gain.disconnect() }
  return oscillator
}

export function importStudioMidi(data: ArrayBuffer): { notes: StudioMidiNote[]; bpm: number } {
  const bytes = new Uint8Array(data)
  const readU16 = (at: number) => (bytes[at] << 8) | bytes[at + 1]
  const readU32 = (at: number) => ((bytes[at] << 24) >>> 0) + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3]
  const textAt = (at: number, length: number) => String.fromCharCode(...bytes.slice(at, at + length))
  if (textAt(0, 4) !== 'MThd' || bytes.length < 14) throw new Error('This is not a valid Standard MIDI File.')
  const headerLength = readU32(4), format = readU16(8), trackCount = readU16(10), division = readU16(12)
  if (format > 1 || !trackCount || !division || (division & 0x8000)) throw new Error('Unsupported MIDI format or time division.')
  let cursor = 8 + headerLength, tempo = 500000
  const notes: StudioMidiNote[] = []
  let id = 0
  for (let trackIndex = 0; trackIndex < trackCount && cursor + 8 <= bytes.length; trackIndex++) {
    if (textAt(cursor, 4) !== 'MTrk') throw new Error('MIDI track header is malformed.')
    const length = readU32(cursor + 4), end = Math.min(bytes.length, cursor + 8 + length)
    cursor += 8
    let tick = 0, runningStatus = 0
    const active = new Map<string, { tick: number; pitch: number; velocity: number }>()
    const readVar = () => {
      let value = 0, byte = 0
      do { if (cursor >= end) throw new Error('MIDI event is truncated.'); byte = bytes[cursor++]; value = (value << 7) | (byte & 0x7f) } while (byte & 0x80)
      return value
    }
    while (cursor < end) {
      tick += readVar()
      let status = bytes[cursor++]
      if (status < 0x80) { cursor--; status = runningStatus } else if (status < 0xf0) runningStatus = status
      if (status === 0xff) {
        const type = bytes[cursor++], size = readVar()
        if (type === 0x51 && size === 3 && cursor + 2 < end) tempo = (bytes[cursor] << 16) | (bytes[cursor + 1] << 8) | bytes[cursor + 2]
        cursor += size
        if (type === 0x2f) break
        continue
      }
      if (status === 0xf0 || status === 0xf7) { cursor += readVar(); continue }
      const command = status & 0xf0, channel = status & 0x0f
      const first = bytes[cursor++], second = command === 0xc0 || command === 0xd0 ? 0 : bytes[cursor++]
      if (command === 0x90 && second > 0) active.set(channel + ':' + first, { tick, pitch: first, velocity: second })
      else if (command === 0x80 || (command === 0x90 && second === 0)) {
        const key = channel + ':' + first, start = active.get(key)
        if (start) {
          notes.push({ id: 'midi-import-' + (++id), pitch: start.pitch, startBeat: start.tick / division, durationBeats: Math.max(0.0625, (tick - start.tick) / division), velocity: start.velocity / 127, instrument: 'synth' })
          active.delete(key)
        }
      }
    }
    cursor = end
  }
  if (!notes.length) throw new Error('No playable note events were found in this MIDI file.')
  return { notes, bpm: Math.round(60000000 / Math.max(1, tempo)) }
}
