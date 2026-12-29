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
