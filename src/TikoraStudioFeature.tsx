import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import './tikora-studio.css'
import { STUDIO_PITCHES, STUDIO_DRUM_PITCHES, exportStudioMidi, importStudioMidi, scheduleStudioNote } from './midi-engine'
import type { StudioMidiNote } from './midi-engine'
import { STUDIO_COURSES } from './course-catalog'
import { createStudioZip } from './project-archive'
import StudioRoomViewer from './StudioRoomViewer'

type Track = { id: string; name: string; source: string; sourceBlob: Blob; buffer: AudioBuffer; gain: number; pan: number; low: number; mid: number; high: number; muted: boolean; solo: boolean; trimStart?: number; trimEnd?: number; offset?: number; fadeIn?: number; fadeOut?: number }
type SavedProject = { id: string; title: string; artist: string; bpm: number; lyrics?: string; masterThreshold: number; masterRatio: number; masterReverb?: number; masterDelay?: number; wavBitDepth?: 16 | 24 | 32; exportSampleRate?: 44100 | 48000 | 96000; tracks: Omit<Track, 'buffer'>[]; midiNotes?: StudioMidiNote[]; midiInstrument?: StudioMidiNote['instrument']; updatedAt: string }
function clipLength(track: Track) { return Math.max(0.01, (track.trimEnd ?? track.buffer.duration) - (track.trimStart ?? 0)) }
function applyClipEnvelope(gain: GainNode, track: Track, when: number, elapsed: number, remaining: number, length: number) {
  const fadeIn = Math.min(track.fadeIn ?? 0, length)
  const fadeOut = Math.min(track.fadeOut ?? 0, Math.max(0, length - fadeIn))
  const inLevel = fadeIn > 0 ? Math.min(1, elapsed / fadeIn) : 1
  const outLevel = fadeOut > 0 ? Math.min(1, remaining / fadeOut) : 1
  gain.gain.setValueAtTime(Math.max(0.0001, track.gain * Math.min(inLevel, outLevel)), when)
  if (fadeIn > elapsed) gain.gain.linearRampToValueAtTime(track.gain, when + (fadeIn - elapsed))
  if (fadeOut > 0) {
    const fadeStart = length - fadeOut
    if (elapsed < fadeStart) gain.gain.setValueAtTime(track.gain, when + (fadeStart - elapsed))
    gain.gain.linearRampToValueAtTime(0.0001, when + remaining)
  }
}
function openStudioDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('tikora-studio-local-projects', 1)
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('projects')) request.result.createObjectStore('projects', { keyPath: 'id' }) }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open local Studio project storage.'))
  })
}
type Workspace = 'music' | 'lyrics' | 'video' | 'artwork' | 'sounds' | 'learn' | 'room'
export type TikoraStudioFeatureProps = { userId: string; displayName?: string; onClose?: () => void; VideoEditorComponent?: ComponentType<{ sourceFile: File | null; musicFile?: File | null; onExport: (file: File) => void; onNotice: (message: string) => void }>; ArtworkEditorComponent?: ComponentType<{ files: File[]; onExport: (index: number, file: File) => void; onNotice: (message: string) => void }>; AudioLibraryComponent?: ComponentType<{ session: any }>; session?: any; onOpenAcademy?: () => void }

function uid() { return crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random() }
function wavBlob(buffer: AudioBuffer, bitDepth: 16 | 24 | 32 = 24) {
  const channels = buffer.numberOfChannels, frames = buffer.length, bytes = bitDepth / 8, size = frames * channels * bytes
  const data = new ArrayBuffer(44 + size), view = new DataView(data)
  const str = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)) }
  str(0, 'RIFF'); view.setUint32(4, 36 + size, true); str(8, 'WAVE'); str(12, 'fmt '); view.setUint32(16, 16, true)
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); view.setUint16(22, channels, true); view.setUint32(24, buffer.sampleRate, true)
  view.setUint32(28, buffer.sampleRate * channels * bytes, true); view.setUint16(32, channels * bytes, true); view.setUint16(34, bitDepth, true)
  str(36, 'data'); view.setUint32(40, size, true)
  const source = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel)); let at = 44
  for (let frame = 0; frame < frames; frame++) for (let channel = 0; channel < channels; channel++) {
    const sample = Math.max(-1, Math.min(1, source[channel][frame]))
    if (bitDepth === 16) { view.setInt16(at, sample < 0 ? sample * 32768 : sample * 32767, true); at += 2 }
    else if (bitDepth === 24) {
      let value = sample < 0 ? Math.round(sample * 8388608) : Math.round(sample * 8388607)
      if (value < 0) value += 0x1000000
      view.setUint8(at, value & 255); view.setUint8(at + 1, (value >>> 8) & 255); view.setUint8(at + 2, (value >>> 16) & 255); at += 3
    } else { view.setFloat32(at, sample, true); at += 4 }
  }
  return new Blob([data], { type: 'audio/wav' })
}
function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('Could not package source media.'))
    reader.readAsDataURL(blob)
  })
}
function dataUrlToBlob(value: string) {
  const match = /^data:([^;,]+)?;base64,(.*)$/.exec(value)
  if (!match) throw new Error('Project media data is malformed.')
  const binary = atob(match[2])
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return new Blob([bytes.buffer], { type: match[1] || 'application/octet-stream' })
}
function connectMasterEffects(context: BaseAudioContext, input: AudioNode, reverbMix: number, delayMix: number) {
  const limiter = context.createDynamicsCompressor()
  limiter.threshold.value = -1
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.001
  limiter.release.value = 0.08
  input.connect(limiter)
  limiter.connect(context.destination)

  if (reverbMix > 0) {
    const impulse = context.createBuffer(2, Math.floor(context.sampleRate * 1.35), context.sampleRate)
    for (let channel = 0; channel < impulse.numberOfChannels; channel++) {
      const data = impulse.getChannelData(channel)
      for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / data.length, 2.8)
    }
    const convolver = context.createConvolver(), send = context.createGain()
    convolver.buffer = impulse
    send.gain.value = reverbMix * 0.45
    input.connect(send).connect(convolver).connect(limiter)
  }
  if (delayMix > 0) {
    const delay = context.createDelay(1.5), send = context.createGain(), feedback = context.createGain(), wet = context.createGain()
    delay.delayTime.value = 0.28
    send.gain.value = delayMix * 0.5
    feedback.gain.value = 0.24
    wet.gain.value = 0.6
    input.connect(send).connect(delay)
    delay.connect(feedback).connect(delay)
    delay.connect(wet).connect(limiter)
  }
}
async function saveFile(blob: Blob, name: string) {
  const picker = (window as Window & { showSaveFilePicker?: (options: unknown) => Promise<{ createWritable: () => Promise<{ write: (value: Blob) => Promise<void>; close: () => Promise<void> }> }> }).showSaveFilePicker
  if (picker) {
    const handle = await picker({ suggestedName: name }), writer = await handle.createWritable()
    await writer.write(blob); await writer.close(); return
  }
  const url = URL.createObjectURL(blob), anchor = document.createElement('a')
  anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1200)
}

export default function TikoraStudioFeature({ userId, displayName = 'TIKORA creator', onClose, VideoEditorComponent, ArtworkEditorComponent, AudioLibraryComponent, session, onOpenAcademy }: TikoraStudioFeatureProps) {
  const [workspace, setWorkspace] = useState<Workspace>('music')
  const [selectedCourseId, setSelectedCourseId] = useState('recording')
  const [selectedLessonIndex, setSelectedLessonIndex] = useState(0)
  const [completedLessons, setCompletedLessons] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('tikora-studio-course-progress:' + userId) || '[]') as string[] }
    catch { return [] }
  })
  const selectedCourse = STUDIO_COURSES.find(course => course.id === selectedCourseId) ?? STUDIO_COURSES[0]!
  const selectedLesson = selectedCourse.lessons[selectedLessonIndex] ?? selectedCourse.lessons[0]!

  const [title, setTitle] = useState('Untitled production')
  const [artist, setArtist] = useState(displayName)
  const [lyrics, setLyrics] = useState('')
  const [bpm, setBpm] = useState(100)
  const [masterThreshold, setMasterThreshold] = useState(-10)
  const [masterRatio, setMasterRatio] = useState(4)
  const [masterReverb, setMasterReverb] = useState(0.15)
  const [masterDelay, setMasterDelay] = useState(0.08)
  const [wavBitDepth, setWavBitDepth] = useState<16 | 24 | 32>(24)
  const [exportSampleRate, setExportSampleRate] = useState<44100 | 48000 | 96000>(48000)
  const [savedProjects, setSavedProjects] = useState<SavedProject[]>([])
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [tracks, setTracks] = useState<Track[]>([])
  const [midiNotes, setMidiNotes] = useState<StudioMidiNote[]>([])
  const [midiInstrument, setMidiInstrument] = useState<StudioMidiNote['instrument']>('synth')
  const [playing, setPlaying] = useState(false)
  const [recording, setRecording] = useState(false)
  const [position, setPosition] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('Import audio or record a take to begin.')
  const [videoUrl, setVideoUrl] = useState('')
  const [videoFile, setVideoFile] = useState<File | null>(null)
  const [videoMusicFile, setVideoMusicFile] = useState<File | null>(null)
  const [artworkFiles, setArtworkFiles] = useState<File[]>([])
  const [videoTitle, setVideoTitle] = useState('')
  const [videoDuration, setVideoDuration] = useState(0)
  const [inPoint, setInPoint] = useState(0)
  const [outPoint, setOutPoint] = useState(0)
  const [rendering, setRendering] = useState(false)
  const context = useRef<AudioContext | null>(null)
  const sources = useRef<AudioScheduledSourceNode[]>([])
  const startAt = useRef(0)
  const offset = useRef(0)
  const mediaRecorder = useRef<MediaRecorder | null>(null)
  const mediaStream = useRef<MediaStream | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const frameRef = useRef<number | null>(null)
  const visiblePitches = midiInstrument === 'drums' ? STUDIO_DRUM_PITCHES : STUDIO_PITCHES
  const duration = useMemo(() => Math.max(tracks.reduce((max, track) => Math.max(max, (track.offset ?? 0) + clipLength(track)), 0), midiNotes.reduce((max, note) => Math.max(max, (note.startBeat + note.durationBeats) * 60 / bpm), 0)), [tracks, midiNotes, bpm])
  const audible = useMemo(() => tracks.some(track => track.solo) ? tracks.filter(track => track.solo && !track.muted) : tracks.filter(track => !track.muted), [tracks])
  const getAudioContext = useCallback(() => { if (!context.current) context.current = new AudioContext(); return context.current }, [])

  useEffect(() => () => {
    sources.current.forEach(source => { try { source.stop() } catch { /* already stopped */ } })
    mediaStream.current?.getTracks().forEach(track => track.stop())
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    void context.current?.close()
  }, [])
  useEffect(() => {
    if (!videoUrl) return
    return () => URL.revokeObjectURL(videoUrl)
  }, [videoUrl])

  const importAudio = async (files: FileList | File[]) => {
    const ctx = getAudioContext(), accepted = Array.from(files).filter(file => file.type.startsWith('audio/'))
    if (!accepted.length) { setNotice('Choose a browser-decodable audio file.'); return }
    setBusy(true)
    try {
      const added: Track[] = []
      for (const file of accepted) {
        const buffer = await ctx.decodeAudioData(await file.arrayBuffer())
        added.push({ id: uid(), name: file.name.replace(/\.[^.]+$/, ''), source: file.name, sourceBlob: file, buffer, gain: 0.85, pan: 0, low: 0, mid: 0, high: 0, muted: false, solo: false, trimStart: 0, trimEnd: buffer.duration, offset: 0, fadeIn: 0, fadeOut: 0 })
      }
      setTracks(current => [...current, ...added]); setNotice('Imported ' + added.length + ' audio track(s).')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Audio import failed.') }
    finally { setBusy(false) }
  }

  const stop = (reset = false) => {
    sources.current.forEach(source => { try { source.stop() } catch { /* stopped */ } }); sources.current = []
    if (context.current && playing) offset.current = Math.max(0, context.current.currentTime - startAt.current)
    if (reset) offset.current = 0
    setPosition(offset.current); setPlaying(false)
  }
  const play = async () => {
    if (!tracks.length && !midiNotes.length) { setNotice('Add an audio track or MIDI note before playback.'); return }
    const ctx = getAudioContext(); await ctx.resume()
    const at = Math.min(offset.current, Math.max(0, duration - 0.01)), active: AudioScheduledSourceNode[] = []
    const master = ctx.createDynamicsCompressor()
    master.threshold.value = masterThreshold; master.knee.value = 6; master.ratio.value = masterRatio; master.attack.value = 0.003; master.release.value = 0.22
    connectMasterEffects(ctx, master, masterReverb, masterDelay)
    for (const track of audible) {
      const trimStart = track.trimStart ?? 0, trimEnd = track.trimEnd ?? track.buffer.duration, clipDuration = Math.max(0.01, trimEnd - trimStart), clipStart = track.offset ?? 0, clipEnd = clipStart + clipDuration
      if (at >= clipEnd) continue
      const elapsed = Math.max(0, at - clipStart), sourceOffset = trimStart + elapsed, remaining = Math.max(0.01, trimEnd - sourceOffset), when = ctx.currentTime + Math.max(0, clipStart - at)
      const source = ctx.createBufferSource(), low = ctx.createBiquadFilter(), mid = ctx.createBiquadFilter(), high = ctx.createBiquadFilter(), gain = ctx.createGain(), pan = ctx.createStereoPanner()
      source.buffer = track.buffer
      low.type = 'lowshelf'; low.frequency.value = 120; low.gain.value = track.low
      mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8; mid.gain.value = track.mid
      high.type = 'highshelf'; high.frequency.value = 8000; high.gain.value = track.high
      applyClipEnvelope(gain, track, when, elapsed, remaining, clipDuration); pan.pan.value = track.pan
      source.connect(low).connect(mid).connect(high).connect(gain).connect(pan).connect(master)
      source.start(when, sourceOffset, remaining); active.push(source)
    }
    const secondsPerBeat = 60 / bpm
    for (const note of midiNotes) {
      const noteStart = note.startBeat * secondsPerBeat
      if (noteStart >= at && noteStart <= duration) active.push(scheduleStudioNote(ctx, master, note, ctx.currentTime + (noteStart - at), secondsPerBeat))
    }
    if (!active.length) { setNotice('No audible tracks or MIDI notes at this playhead.'); return }
    sources.current = active; startAt.current = ctx.currentTime - at; offset.current = at; setPlaying(true); setNotice('Playback running.')
    let ended = 0
    active.forEach(source => {
      source.onended = () => {
        ended += 1
        if (ended === active.length && sources.current.length > 0) {
          sources.current = []; offset.current = 0; setPosition(0); setPlaying(false)
        }
      }
    })
  }
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => { if (context.current) setPosition(Math.min(duration, Math.max(0, context.current.currentTime - startAt.current))); raf = requestAnimationFrame(tick) }
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf)
  }, [playing, duration])

  const record = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setNotice('Microphone recording is not supported in this browser.'); return }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type))
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined), chunks: BlobPart[] = []
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onerror = () => setNotice('The microphone recorder reported an error.')
      recorder.onstop = async () => {
        try {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }), buffer = await getAudioContext().decodeAudioData(await blob.arrayBuffer())
          setTracks(current => [...current, { id: uid(), name: 'Vocal take ' + (current.length + 1), source: 'microphone recording', sourceBlob: blob, buffer, gain: 1, pan: 0, low: 0, mid: 0, high: 0, muted: false, solo: false, trimStart: 0, trimEnd: buffer.duration, offset: 0, fadeIn: 0, fadeOut: 0 }])
          setNotice('Recording added as a new audio track.')
        } catch (error) { setNotice(error instanceof Error ? error.message : 'Recording could not be decoded.') }
        finally { stream.getTracks().forEach(track => track.stop()); mediaStream.current = null }
      }
      mediaRecorder.current = recorder; mediaStream.current = stream; recorder.start(250); setRecording(true); setNotice('Recording from microphone.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Microphone permission failed.') }
  }
  const stopRecord = () => { if (mediaRecorder.current?.state !== 'inactive') mediaRecorder.current?.stop(); setRecording(false) }

  const createMixdownFile = async () => {
    if (!tracks.length && !midiNotes.length) throw new Error('Add audio or MIDI content before using the current mix.')
    const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * exportSampleRate)), exportSampleRate)
    const master = offline.createDynamicsCompressor()
    master.threshold.value = masterThreshold; master.knee.value = 6; master.ratio.value = masterRatio; master.attack.value = 0.003; master.release.value = 0.22
    connectMasterEffects(offline, master, masterReverb, masterDelay)
    for (const note of midiNotes) scheduleStudioNote(offline, master, note, note.startBeat * 60 / bpm, 60 / bpm)
    for (const track of audible) {
      const source = offline.createBufferSource(), low = offline.createBiquadFilter(), mid = offline.createBiquadFilter(), high = offline.createBiquadFilter(), gain = offline.createGain(), pan = offline.createStereoPanner()
      source.buffer = track.buffer
      low.type = 'lowshelf'; low.frequency.value = 120; low.gain.value = track.low
      mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8; mid.gain.value = track.mid
      high.type = 'highshelf'; high.frequency.value = 8000; high.gain.value = track.high
      gain.gain.value = track.gain
      applyClipEnvelope(gain, track, track.offset ?? 0, 0, clipLength(track), clipLength(track))
      pan.pan.value = track.pan
      source.connect(low).connect(mid).connect(high).connect(gain).connect(pan).connect(master)
      source.start(track.offset ?? 0, track.trimStart ?? 0, clipLength(track))
    }
    const blob = wavBlob(await offline.startRendering(), wavBitDepth)
    return new File([blob], (title || 'tikora-project') + '-mix.wav', { type: 'audio/wav' })
  }
  const useCurrentMixAsVideoSoundtrack = async () => {
    setBusy(true)
    try {
      const file = await createMixdownFile()
      setVideoMusicFile(file)
      setNotice('Current Studio mix is ready as the music-video soundtrack.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not prepare the current mix.') }
    finally { setBusy(false) }
  }
  const exportMix = async () => {
    if (!tracks.length && !midiNotes.length) return
    setBusy(true)
    try {
      const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(duration * exportSampleRate)), exportSampleRate)
      const master = offline.createDynamicsCompressor()
      master.threshold.value = masterThreshold; master.knee.value = 6; master.ratio.value = masterRatio; master.attack.value = 0.003; master.release.value = 0.22
      connectMasterEffects(offline, master, masterReverb, masterDelay)
      for (const note of midiNotes) scheduleStudioNote(offline, master, note, note.startBeat * 60 / bpm, 60 / bpm)
      for (const track of audible) {
        const source = offline.createBufferSource(), low = offline.createBiquadFilter(), mid = offline.createBiquadFilter(), high = offline.createBiquadFilter(), gain = offline.createGain(), pan = offline.createStereoPanner()
        source.buffer = track.buffer
        low.type = 'lowshelf'; low.frequency.value = 120; low.gain.value = track.low
        mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.8; mid.gain.value = track.mid
        high.type = 'highshelf'; high.frequency.value = 8000; high.gain.value = track.high
        gain.gain.value = track.gain; pan.pan.value = track.pan
        applyClipEnvelope(gain, track, track.offset ?? 0, 0, clipLength(track), clipLength(track)); pan.pan.value = track.pan
      source.connect(low).connect(mid).connect(high).connect(gain).connect(pan).connect(master); source.start(track.offset ?? 0, track.trimStart ?? 0, clipLength(track))
      }
      await saveFile(wavBlob(await offline.startRendering(), wavBitDepth), (title || 'tikora-project') + '-mix.wav')
      setNotice('Exported stereo ' + (wavBitDepth === 32 ? '32-bit float' : wavBitDepth + '-bit PCM') + ' WAV at ' + (exportSampleRate / 1000) + ' kHz.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'WAV export failed.') }
    finally { setBusy(false) }
  }
  const refreshSavedProjects = async () => {
    try {
      const db = await openStudioDatabase()
      const rows = await new Promise<SavedProject[]>((resolve, reject) => {
        const request = db.transaction('projects', 'readonly').objectStore('projects').getAll()
        request.onsuccess = () => resolve(request.result as SavedProject[])
        request.onerror = () => reject(request.error)
      })
      db.close()
      setSavedProjects(rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Local project list is unavailable.') }
  }
  useEffect(() => { void refreshSavedProjects() }, [])
  useEffect(() => {
    try { localStorage.setItem('tikora-studio-course-progress:' + userId, JSON.stringify(completedLessons)) }
    catch { /* course progress remains available for this session */ }
  }, [completedLessons, userId])
  const exportProjectArchive = async () => {
    try {
      const entries: { path: string; data: Uint8Array }[] = []
      const trackManifest = []
      for (let index = 0; index < tracks.length; index++) {
        const track = tracks[index]
        const originalName = track.source || ('track-' + (index + 1) + '.audio')
        const safeName = originalName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
        const archivePath = 'Audio/Originals/' + String(index + 1).padStart(2, '0') + '-' + safeName
        entries.push({ path: archivePath, data: new Uint8Array(await track.sourceBlob.arrayBuffer()) })
        trackManifest.push({ id: track.id, name: track.name, source: track.source, archivePath, gain: track.gain, pan: track.pan, low: track.low, mid: track.mid, high: track.high, muted: track.muted, solo: track.solo })
      }
      let videoSourcePath: string | null = null
      if (videoFile) {
        const videoName = videoFile.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
        videoSourcePath = 'Video/Source/' + videoName
        entries.push({ path: videoSourcePath, data: new Uint8Array(await videoFile.arrayBuffer()) })
      }
      let videoSoundtrackPath: string | null = null
      if (videoMusicFile) {
        const soundtrackName = videoMusicFile.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
        videoSoundtrackPath = 'Video/Soundtrack/' + soundtrackName
        entries.push({ path: videoSoundtrackPath, data: new Uint8Array(await videoMusicFile.arrayBuffer()) })
      }
      const artworkPaths: string[] = []
      for (let index = 0; index < artworkFiles.length; index++) {
        const file = artworkFiles[index]
        const artworkName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120)
        const path = 'Artwork/Source/' + String(index + 1).padStart(2, '0') + '-' + artworkName
        entries.push({ path, data: new Uint8Array(await file.arrayBuffer()) })
        artworkPaths.push(path)
      }
      let midiPath: string | null = null
      if (midiNotes.length) {
        midiPath = 'MIDI/' + (title || 'song') + '.mid'
        entries.push({ path: midiPath, data: new Uint8Array(await exportStudioMidi(midiNotes, bpm, title).arrayBuffer()) })
      }
      let lyricsPath: string | null = null
      if (lyrics.trim()) {
        lyricsPath = 'Lyrics/' + (title || 'song') + '-lyrics.txt'
        entries.push({ path: lyricsPath, data: new TextEncoder().encode(lyrics) })
      }
      const manifest = { format: 'tikora-studio-project', version: 1, title, artist, bpm, masterThreshold, masterRatio, masterReverb, masterDelay, wavBitDepth, exportSampleRate, midiInstrument, tracks: trackManifest, midiPath, lyricsPath, videoSourcePath, videoSoundtrackPath, artworkPaths, exportedAt: new Date().toISOString() }
      entries.unshift({ path: 'Session/project.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) })
      entries.unshift({ path: 'README.txt', data: new TextEncoder().encode('TIKORA Studio project archive\n\nSession/project.json contains the session metadata and track routing. Audio/Originals contains the imported source media. Video/Source contains the imported video and Video/Soundtrack contains the selected music-video audio. Artwork/Source contains source artwork. MIDI contains the Standard MIDI arrangement. Lyrics contains the song text.\n\nOpen the project JSON and re-import source files into TIKORA Studio if you need to reconstruct the session on another device. The archive is a portable interchange package, not a native Pro Tools, FL Studio or Cubase session.') })
      await saveFile(createStudioZip(entries), (title || 'tikora-session') + '.tikora-studio.zip')
      setNotice('Structured project archive exported with session metadata, source audio, MIDI and lyrics.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Project archive export failed.') }
  }
  const exportProjectBundle = async () => {
    try {
      const payload = {
        format: 'tikora-studio-project', version: 1, title, artist, bpm, lyrics, masterThreshold, masterRatio, masterReverb, masterDelay, wavBitDepth, exportSampleRate,
        midiNotes, midiInstrument,
        tracks: await Promise.all(tracks.map(async ({ buffer: _buffer, sourceBlob, ...track }) => ({
          ...track, sourceDataUrl: await blobToDataUrl(sourceBlob),
        }))),
        exportedAt: new Date().toISOString(),
      }
      await saveFile(new Blob([JSON.stringify(payload)], { type: 'application/json' }), (title || 'tikora-session') + '.tikora-studio.json')
      setNotice('Portable TIKORA Studio project bundle exported with audio sources and MIDI data.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Project bundle export failed.') }
  }
  const importProjectBundle = async (file?: File) => {
    if (!file) return
    setBusy(true)
    try {
      if (file.size > 512 * 1024 * 1024) throw new Error('Project bundles larger than 512 MB are not supported by this browser workspace.')
      const payload = JSON.parse(await file.text())
      if (payload.format !== 'tikora-studio-project' || payload.version !== 1 || !Array.isArray(payload.tracks) || payload.tracks.length > 64 || !Array.isArray(payload.midiNotes) || payload.midiNotes.length > 10000) throw new Error('This is not a supported TIKORA Studio project bundle.')
      const validInstruments = ['synth', 'bass', 'pluck', 'drums']
      const safeNotes: StudioMidiNote[] = payload.midiNotes.map((note: StudioMidiNote) => {
        if (!Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127 || !Number.isFinite(note.startBeat) || note.startBeat < 0 || !Number.isFinite(note.durationBeats) || note.durationBeats <= 0 || !Number.isFinite(note.velocity) || note.velocity < 0 || note.velocity > 1 || !validInstruments.includes(note.instrument)) throw new Error('The project contains an invalid MIDI note.')
        return { ...note, id: String(note.id || uid()) }
      })
      const ctx = getAudioContext(), restored: Track[] = []
      for (const item of payload.tracks) {
        if (typeof item.sourceDataUrl !== 'string' || typeof item.name !== 'string' || typeof item.source !== 'string') throw new Error('The project contains an invalid audio track.')
        const sourceBlob = dataUrlToBlob(item.sourceDataUrl)
        const buffer = await ctx.decodeAudioData(await sourceBlob.arrayBuffer())
        restored.push({
          id: String(item.id || uid()), name: item.name.slice(0, 160), source: item.source.slice(0, 255), sourceBlob, buffer,
          gain: Math.max(0, Math.min(1.5, Number(item.gain) || 0)), pan: Math.max(-1, Math.min(1, Number(item.pan) || 0)),
          low: Math.max(-12, Math.min(12, Number(item.low) || 0)), mid: Math.max(-12, Math.min(12, Number(item.mid) || 0)),
          high: Math.max(-12, Math.min(12, Number(item.high) || 0)), muted: Boolean(item.muted), solo: Boolean(item.solo),
          trimStart: Math.max(0, Math.min(Math.max(0, buffer.duration - 0.01), Number(item.trimStart) || 0)),
          trimEnd: Math.max(Math.max(0, Math.min(Math.max(0, buffer.duration - 0.01), Number(item.trimStart) || 0)) + 0.01, Math.min(buffer.duration, Number(item.trimEnd) || buffer.duration)),
          offset: Math.max(0, Math.min(600, Number(item.offset) || 0)), fadeIn: Math.max(0, Math.min(buffer.duration, Number(item.fadeIn) || 0)), fadeOut: Math.max(0, Math.min(buffer.duration, Number(item.fadeOut) || 0)),
        })
      }
      stop(true); setTracks(restored); setMidiNotes(safeNotes); setMidiInstrument(validInstruments.includes(payload.midiInstrument) ? payload.midiInstrument : 'synth')
      setTitle(String(payload.title || 'Imported production')); setArtist(String(payload.artist || displayName)); setLyrics(String(payload.lyrics || ''))
      setBpm(Math.max(30, Math.min(300, Number(payload.bpm) || 100)))
      setMasterThreshold(Number(payload.masterThreshold) || -10); setMasterRatio(Number(payload.masterRatio) || 4); setMasterReverb(Number(payload.masterReverb) || 0); setMasterDelay(Number(payload.masterDelay) || 0); setWavBitDepth(([16,24,32].includes(Number(payload.wavBitDepth)) ? Number(payload.wavBitDepth) : 24) as 16 | 24 | 32); setExportSampleRate(([44100,48000,96000].includes(Number(payload.exportSampleRate)) ? Number(payload.exportSampleRate) : 48000) as 44100 | 48000 | 96000)
      setCurrentProjectId(null); setSelectedProjectId('')
      setNotice('Imported project bundle with ' + restored.length + ' audio tracks and ' + payload.midiNotes.length + ' MIDI notes. Save locally to keep a browser copy.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Project bundle import failed.') }
    finally { setBusy(false) }
  }
  const saveProjectLocally = async () => {
    try {
      const db = await openStudioDatabase()
      const project: SavedProject = { id: currentProjectId || uid(), title, artist, bpm, lyrics, masterThreshold, masterRatio, masterReverb, masterDelay, wavBitDepth, exportSampleRate, tracks: tracks.map(({ buffer: _buffer, ...track }) => track), midiNotes, midiInstrument, updatedAt: new Date().toISOString() }
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('projects', 'readwrite')
        transaction.objectStore('projects').put(project)
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error ?? new Error('Project save was cancelled.'))
      })
      db.close(); setCurrentProjectId(project.id); setSelectedProjectId(project.id); await refreshSavedProjects()
      setNotice('Project saved in this browser on this device. Export audio separately for external backup.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not save this project locally.') }
  }
  const loadProjectLocally = async () => {
    if (!selectedProjectId) return
    try {
      const db = await openStudioDatabase()
      const project = await new Promise<SavedProject | undefined>((resolve, reject) => {
        const request = db.transaction('projects', 'readonly').objectStore('projects').get(selectedProjectId)
        request.onsuccess = () => resolve(request.result as SavedProject | undefined)
        request.onerror = () => reject(request.error)
      })
      db.close()
      if (!project) throw new Error('The selected local project was not found.')
      const ctx = getAudioContext(), restored: Track[] = []
      for (const track of project.tracks) { const buffer = await ctx.decodeAudioData(await track.sourceBlob.arrayBuffer()); const trimStart = Math.max(0, Math.min(Math.max(0, buffer.duration - 0.01), track.trimStart ?? 0)); restored.push({ ...track, buffer, trimStart, trimEnd: Math.max(trimStart + 0.01, Math.min(buffer.duration, track.trimEnd ?? buffer.duration)), offset: track.offset ?? 0, fadeIn: track.fadeIn ?? 0, fadeOut: track.fadeOut ?? 0 }) }
      stop(true); setTracks(restored); setMidiNotes(project.midiNotes ?? []); setMidiInstrument(project.midiInstrument ?? 'synth'); setTitle(project.title); setArtist(project.artist); setLyrics(project.lyrics ?? ''); setBpm(project.bpm)
      setMasterThreshold(project.masterThreshold); setMasterRatio(project.masterRatio); setMasterReverb(project.masterReverb ?? 0.15); setMasterDelay(project.masterDelay ?? 0.08); setWavBitDepth(project.wavBitDepth ?? 24); setExportSampleRate(project.exportSampleRate ?? 48000); setCurrentProjectId(project.id)
      setNotice('Loaded ' + project.title + ' from this browser.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not reopen this project.') }
  }
  const deleteProjectLocally = async () => {
    if (!selectedProjectId) return
    try {
      const db = await openStudioDatabase()
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('projects', 'readwrite')
        transaction.objectStore('projects').delete(selectedProjectId)
        transaction.oncomplete = () => resolve()
        transaction.onerror = () => reject(transaction.error)
      })
      db.close()
      if (currentProjectId === selectedProjectId) setCurrentProjectId(null)
      setSelectedProjectId(''); await refreshSavedProjects(); setNotice('Deleted the selected local project from this browser.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not delete this local project.') }
  }
  const updateTrack = (id: string, patch: Partial<Track>) => setTracks(current => current.map(track => track.id === id ? { ...track, ...patch } : track))
  const toggleMidiStep = (pitch: number, step: number) => {
    const startBeat = step * 0.25
    setMidiNotes(current => current.some(note => note.pitch === pitch && note.startBeat === startBeat && note.instrument === midiInstrument)
      ? current.filter(note => !(note.pitch === pitch && note.startBeat === startBeat && note.instrument === midiInstrument))
      : [...current, { id: uid(), pitch, startBeat, durationBeats: 0.25, velocity: 0.82, instrument: midiInstrument }])
  }
  const importMidi = async (file?: File) => {
    if (!file) return
    try {
      const imported = importStudioMidi(await file.arrayBuffer())
      setMidiNotes(current => [...current, ...imported.notes])
      setBpm(imported.bpm)
      setNotice('Imported ' + imported.notes.length + ' MIDI note events at ' + imported.bpm + ' BPM.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'MIDI import failed.') }
  }
  const exportMidi = async () => {
    if (!midiNotes.length) { setNotice('Add MIDI notes before exporting.'); return }
    await saveFile(exportStudioMidi(midiNotes, bpm, title), (title || 'tikora-session') + '.mid')
    setNotice('Standard MIDI file exported with tempo and note events.')
  }
  const time = (value: number) => String(Math.floor(value / 60)).padStart(2, '0') + ':' + String(Math.floor(value % 60)).padStart(2, '0')

  const loadVideo = (file?: File) => {
    if (!file || !file.type.startsWith('video/')) return
    if (videoUrl) URL.revokeObjectURL(videoUrl)
    setVideoUrl(URL.createObjectURL(file)); setVideoFile(file); setVideoTitle(file.name.replace(/\.[^.]+$/, '')); setInPoint(0); setOutPoint(0)
  }
  const captureThumbnail = async () => {
    const video = videoRef.current, canvas = canvasRef.current
    if (!video || !canvas || !video.videoWidth) return
    canvas.width = video.videoWidth; canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d'); if (!ctx) return
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const band = Math.max(70, canvas.height * 0.16); ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, canvas.height - band, canvas.width, band)
    ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.max(24, canvas.width * 0.045) + 'px system-ui'
    ctx.fillText(videoTitle.slice(0, 55), canvas.width * 0.04, canvas.height - band * 0.3, canvas.width * 0.92)
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('PNG encoding failed')), 'image/png'))
    await saveFile(blob, (videoTitle || 'music-video') + '-thumbnail.png')
  }
  const renderVideo = async () => {
    const video = videoRef.current, canvas = canvasRef.current
    if (!video || !canvas || !videoUrl) return
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type))
    if (!canvas.captureStream || !mime) { setNotice('A supported WebM video encoder is unavailable.'); return }
    setRendering(true)
    try {
      canvas.width = video.videoWidth || 1280; canvas.height = video.videoHeight || 720
      const ctx = canvas.getContext('2d'); if (!ctx) throw new Error('Canvas rendering is unavailable.')
      const stream = canvas.captureStream(30), audioCapture = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream?.()
      audioCapture?.getAudioTracks().forEach(track => stream.addTrack(track))
      const chunks: BlobPart[] = [], recorder = new MediaRecorder(stream, { mimeType: mime })
      const finished = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
        recorder.onerror = () => reject(new Error('Video encoder failed.'))
        recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }))
      })
      const start = Math.max(0, inPoint), end = outPoint > start ? Math.min(outPoint, video.duration) : video.duration
      if (!(end > start)) throw new Error('Set a valid video in/out range.')
      video.currentTime = start
      await new Promise<void>(resolve => video.addEventListener('seeked', () => resolve(), { once: true }))
      await video.play(); recorder.start(400)
      const draw = () => {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const band = Math.max(60, canvas.height * 0.14); ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(0, canvas.height - band, canvas.width, band)
        ctx.fillStyle = '#fff'; ctx.font = 'bold ' + Math.max(22, canvas.width * 0.035) + 'px system-ui'
        ctx.fillText(videoTitle.slice(0, 60), canvas.width * 0.04, canvas.height - band * 0.3, canvas.width * 0.92)
        if (video.currentTime >= end || video.paused) { video.pause(); recorder.stop(); return }
        frameRef.current = requestAnimationFrame(draw)
      }
      frameRef.current = requestAnimationFrame(draw)
      await saveFile(await finished, (videoTitle || 'tikora-music-video') + '.webm')
      setNotice('Rendered video exported as WebM. Codec and quality depend on this browser.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Video render failed.') }
    finally { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current); setRendering(false); video.pause() }
  }

  return <main className="tikora-studio" data-tikora-studio-user={userId}>
    <header className="ts-header"><div className="ts-brand"><span className="ts-mark">T</span><div><strong>TIKORA Studio</strong><small>Professional music & media production</small></div></div><div className="ts-header-actions"><span>Signed in as {displayName}</span>{onClose && <button type="button" onClick={onClose}>Close Studio</button>}</div></header>
    <nav className="ts-tabs" aria-label="Studio workspaces">{([['music', 'Music Production'], ['lyrics', 'Songwriting & Lyrics'], ['video', 'Music Video'], ['room', '3D Studio Room'], ['artwork', 'Artwork & Thumbnails'], ['sounds', 'Sound Library'], ['learn', 'Courses']] as [Workspace, string][]).map(([id, label]) => <button key={id} type="button" className={workspace === id ? 'active' : ''} onClick={() => setWorkspace(id)}>{label}</button>)}</nav>
    {workspace === 'music' && <section className="ts-panel">
      <div className="ts-project"><label>Song title<input value={title} onChange={event => setTitle(event.target.value)} /></label><label>Artist<input value={artist} onChange={event => setArtist(event.target.value)} /></label><label>BPM<input type="number" min="30" max="300" value={bpm} onChange={event => setBpm(Math.max(30, Math.min(300, Number(event.target.value) || 100)))} /></label></div>
      <div className="ts-transport"><button type="button" onClick={() => playing ? stop() : void play()} disabled={busy || recording}>{playing ? 'Pause' : 'Play'}</button><button type="button" onClick={() => stop(true)}>Stop</button><button type="button" onClick={() => void record()} disabled={recording || playing || busy}>Record</button><button type="button" onClick={stopRecord} disabled={!recording}>Stop recording</button><button type="button" onClick={() => void exportMix()} disabled={(!tracks.length && !midiNotes.length) || busy}>{busy ? 'Rendering…' : 'Export WAV mix'}</button><button type="button" onClick={() => void exportMidi()} disabled={!midiNotes.length}>Export MIDI</button><label className="ts-upload">Import MIDI<input type="file" accept=".mid,.midi,audio/midi,audio/x-midi" onChange={event => { void importMidi(event.target.files?.[0]); event.currentTarget.value = '' }} /></label><button type="button" onClick={() => void saveProjectLocally()}>Save project locally</button><button type="button" onClick={() => void exportProjectBundle()} disabled={busy}>Export project bundle</button><button type="button" onClick={() => void exportProjectArchive()} disabled={busy}>Export structured ZIP</button><label className="ts-upload">Import project<input type="file" accept=".json,application/json" onChange={event => { void importProjectBundle(event.target.files?.[0]); event.currentTarget.value = '' }} /></label><select aria-label="Saved local projects" value={selectedProjectId} onChange={event => setSelectedProjectId(event.target.value)}><option value="">Saved projects ({savedProjects.length})</option>{savedProjects.map(project => <option key={project.id} value={project.id}>{project.title} · {new Date(project.updatedAt).toLocaleString()}</option>)}</select><button type="button" onClick={() => void loadProjectLocally()} disabled={!selectedProjectId}>Open project</button><button type="button" onClick={() => void deleteProjectLocally()} disabled={!selectedProjectId}>Delete saved</button><label className="ts-upload">Import audio<input type="file" accept="audio/*" multiple onChange={event => { if (event.target.files) void importAudio(event.target.files); event.currentTarget.value = '' }} /></label><span>{time(position)} / {time(duration)}</span></div>
      <section className="ts-midi"><div className="ts-midi-heading"><div><strong>MIDI PIANO ROLL & STEP SEQUENCER</strong><small>16-step bar · chromatic pitches / GM drum map · saved with this project</small></div><label>Instrument<select value={midiInstrument} onChange={event => setMidiInstrument(event.target.value as StudioMidiNote['instrument'])}><option value="synth">Synth lead</option><option value="bass">Bass</option><option value="pluck">Plucked keys</option><option value="drums">Electronic drums</option></select></label><button type="button" onClick={() => setMidiNotes([])} disabled={!midiNotes.length}>Clear MIDI</button></div><div className="ts-piano-roll"><div className="ts-piano-labels">{visiblePitches.map(pitch => <span key={pitch.note}>{pitch.label}</span>)}</div><div className="ts-piano-grid">{visiblePitches.map(pitch => <div className="ts-piano-row" key={pitch.note}>{Array.from({ length: 16 }, (_, step) => <button key={step} type="button" aria-label={'Toggle ' + pitch.label + ' step ' + (step + 1)} aria-pressed={midiNotes.some(note => note.pitch === pitch.note && note.startBeat === step * 0.25 && note.instrument === midiInstrument)} className={midiNotes.some(note => note.pitch === pitch.note && note.startBeat === step * 0.25 && note.instrument === midiInstrument) ? 'on' : ''} onClick={() => toggleMidiStep(pitch.note, step)} />)}</div>)}</div></div><p>{midiNotes.length} notes · 1 bar · tempo follows {bpm} BPM. Select a cell to add or remove a note.</p></section>
      <div className="ts-master"><strong>MASTER BUS</strong><label>WAV bit depth<select value={wavBitDepth} onChange={event => setWavBitDepth(Number(event.target.value) as 16 | 24 | 32)}><option value={16}>16-bit PCM</option><option value={24}>24-bit PCM</option><option value={32}>32-bit float</option></select></label><label>Export sample rate<select value={exportSampleRate} onChange={event => setExportSampleRate(Number(event.target.value) as 44100 | 48000 | 96000)}><option value={44100}>44.1 kHz</option><option value={48000}>48 kHz</option><option value={96000}>96 kHz</option></select></label><label>Reverb send <input type="range" min="0" max="1" step=".01" value={masterReverb} onChange={event => setMasterReverb(Number(event.target.value))} /> {Math.round(masterReverb * 100)}%</label><label>Delay send <input type="range" min="0" max="1" step=".01" value={masterDelay} onChange={event => setMasterDelay(Number(event.target.value))} /> {Math.round(masterDelay * 100)}%</label><span>True-peak safety limiter enabled</span><label>Compressor threshold <input type="range" min="-36" max="0" step="1" value={masterThreshold} onChange={event => setMasterThreshold(Number(event.target.value))} /> {masterThreshold} dB</label><label>Ratio <input type="range" min="1" max="12" step=".5" value={masterRatio} onChange={event => setMasterRatio(Number(event.target.value))} /> {masterRatio}:1</label></div><div className="ts-ruler"><span>00:00</span><span>{time(duration / 4)}</span><span>{time(duration / 2)}</span><span>{time(duration * .75)}</span><span>{time(duration)}</span></div>
      {tracks.length === 0 && midiNotes.length === 0 ? <div className="ts-empty"><strong>Your recording session starts here</strong><p>Import audio tracks or record a microphone take. Browser-supported WAV, MP3, FLAC, AAC and other decodable formats can be used.</p></div> : tracks.map((track, index) => <article className="ts-track" key={track.id}>
        <div className="ts-track-controls"><strong>{index + 1}. {track.name}</strong><small>{track.source} · {track.buffer.sampleRate} Hz · clip {time((track.trimEnd ?? track.buffer.duration) - (track.trimStart ?? 0))} · offset {time(track.offset ?? 0)}</small><div className="ts-track-actions"><button type="button" onClick={() => updateTrack(track.id, { muted: !track.muted })}>{track.muted ? 'Unmute' : 'Mute'}</button><button type="button" onClick={() => updateTrack(track.id, { solo: !track.solo })}>{track.solo ? 'Unsolo' : 'Solo'}</button><button type="button" onClick={() => setTracks(current => current.filter(item => item.id !== track.id))}>Remove</button></div><label>Level<input type="range" min="0" max="1.5" step=".01" value={track.gain} onChange={event => updateTrack(track.id, { gain: Number(event.target.value) })} /></label><label>Pan<input type="range" min="-1" max="1" step=".01" value={track.pan} onChange={event => updateTrack(track.id, { pan: Number(event.target.value) })} /></label><label>Low EQ<input type="range" min="-12" max="12" step=".5" value={track.low} onChange={event => updateTrack(track.id, { low: Number(event.target.value) })} /></label><label>Mid EQ<input type="range" min="-12" max="12" step=".5" value={track.mid} onChange={event => updateTrack(track.id, { mid: Number(event.target.value) })} /></label><label>High EQ<input type="range" min="-12" max="12" step=".5" value={track.high} onChange={event => updateTrack(track.id, { high: Number(event.target.value) })} /></label><label>Trim start <small>{time(track.trimStart ?? 0)}</small><input type="range" min="0" max={Math.max(0, (track.trimEnd ?? track.buffer.duration) - .05)} step=".01" value={track.trimStart ?? 0} onChange={event => updateTrack(track.id, { trimStart: Math.min(Number(event.target.value), (track.trimEnd ?? track.buffer.duration) - .05) })} /></label><label>Trim end <small>{time(track.trimEnd ?? track.buffer.duration)}</small><input type="range" min={(track.trimStart ?? 0) + .05} max={track.buffer.duration} step=".01" value={track.trimEnd ?? track.buffer.duration} onChange={event => updateTrack(track.id, { trimEnd: Number(event.target.value) })} /></label><label>Timeline offset <input type="number" min="0" max="600" step=".1" value={track.offset ?? 0} onChange={event => updateTrack(track.id, { offset: Math.max(0, Number(event.target.value) || 0) })} /></label><label>Fade in <input type="range" min="0" max={Math.min(10, clipLength(track))} step=".05" value={track.fadeIn ?? 0} onChange={event => updateTrack(track.id, { fadeIn: Number(event.target.value) })} /></label><label>Fade out <input type="range" min="0" max={Math.min(10, clipLength(track))} step=".05" value={track.fadeOut ?? 0} onChange={event => updateTrack(track.id, { fadeOut: Number(event.target.value) })} /></label></div>
        <div className="ts-wave">{Array.from({ length: 96 }, (_, i) => { const data = track.buffer.getChannelData(0), start = Math.floor(i / 96 * data.length), end = Math.max(start + 1, Math.floor((i + 1) / 96 * data.length)); let peak = 0; for (let j = start; j < end; j += Math.max(1, Math.floor((end - start) / 20))) peak = Math.max(peak, Math.abs(data[j] || 0)); return <i key={i} style={{ height: Math.max(4, peak * 92) + '%' }} /> })}<b style={{ left: (duration ? position / duration * 100 : 0) + '%' }} /></div>
      </article>)}
      <p className="ts-notice" role="status">{notice}</p><aside className="ts-limits"><strong>Engine capabilities:</strong> synchronized stereo playback, per-track clip trim, timeline offset, fade-in/fade-out, gain/pan/3-band EQ/mute/solo, master-bus compression, reverb and delay sends, output limiting, microphone capture, a 16-step MIDI piano roll, four built-in oscillator instruments, standard MIDI import/export, and stereo WAV mixdown at selectable 44.1/48/96 kHz with 16-bit PCM, 24-bit PCM or 32-bit float. Tempo-aware stretching, third-party plugin hosting, native hardware routing, multichannel export and advanced restoration/mastering processors are not yet implemented.</aside>
    </section>}
    {workspace === 'lyrics' && <section className="ts-panel"><div className="ts-heading"><div><small>SONGWRITING WORKSPACE</small><h1>Lyrics & Song Structure</h1><p>Write and organize verses, pre-choruses, hooks, bridges and outros. Lyrics are saved with the Studio project.</p></div><button type="button" onClick={() => void saveFile(new Blob([lyrics], { type: 'text/plain;charset=utf-8' }), (title || 'song') + '-lyrics.txt')}>Export lyrics TXT</button></div><div className="ts-lyric-tools">{['[Intro]','[Verse 1]','[Pre-Chorus]','[Chorus]','[Verse 2]','[Bridge]','[Final Chorus]','[Outro]'].map(section => <button type="button" key={section} onClick={() => setLyrics(current => (current && !current.endsWith('\n') ? current + '\n' : current) + section + '\n')}>{section}</button>)}</div><label className="ts-lyrics-label">Song lyrics<textarea value={lyrics} onChange={event => setLyrics(event.target.value)} rows={22} placeholder="[Verse 1]\nWrite your lyrics here...\n\n[Chorus]\nWrite your hook here..." /></label><div className="ts-lyric-footer"><span>{lyrics.trim() ? lyrics.trim().split(/\s+/).length : 0} words · {lyrics.split('\n').length} lines</span><button type="button" onClick={() => setLyrics('')} disabled={!lyrics}>Clear lyrics</button></div></section>}
    {workspace === 'video' && <section className="ts-panel"><div className="ts-heading"><div><small>SEPARATE VIDEO WORKSPACE</small><h1>Music Video Studio</h1><p>Use TIKORA's existing video editor for trim, looks, aspect ratios, templates, transitions, camera capture, voiceover and rendered exports.</p></div><label className="ts-upload">Import video<input type="file" accept="video/*" onChange={event => { loadVideo(event.target.files?.[0]); event.currentTarget.value = '' }} /></label><label className="ts-upload">Add song soundtrack<input type="file" accept="audio/*" onChange={event => { setVideoMusicFile(event.target.files?.[0] ?? null); event.currentTarget.value = '' }} /></label><button type="button" onClick={() => void useCurrentMixAsVideoSoundtrack()} disabled={busy || (!tracks.length && !midiNotes.length)}>Use current Studio mix</button>{videoMusicFile && <span className="ts-file-label">Soundtrack: {videoMusicFile.name}</span>}</div>
      {VideoEditorComponent ? <VideoEditorComponent sourceFile={videoFile} musicFile={videoMusicFile} onExport={file => { void saveFile(file, file.name); setNotice('Edited video saved to your selected download destination.') }} onNotice={setNotice} /> :
        videoUrl ? <><video ref={videoRef} src={videoUrl} controls playsInline onLoadedMetadata={event => { setVideoDuration(event.currentTarget.duration); setOutPoint(event.currentTarget.duration) }} /><div className="ts-project"><label>Video title<input value={videoTitle} onChange={event => setVideoTitle(event.target.value)} /></label><label>In point (seconds)<input type="number" min="0" max={videoDuration} step=".1" value={inPoint} onChange={event => setInPoint(Number(event.target.value))} /></label><label>Out point (seconds)<input type="number" min={inPoint} max={videoDuration} step=".1" value={outPoint} onChange={event => setOutPoint(Number(event.target.value))} /></label></div><div className="ts-transport"><button type="button" onClick={() => void captureThumbnail()}>Capture thumbnail PNG</button><button type="button" disabled={rendering} onClick={() => void renderVideo()}>{rendering ? 'Rendering…' : 'Render WebM video'}</button></div></> : <div className="ts-empty"><strong>Start a separate music-video project</strong><p>Import a local video to begin. This video timeline is independent of the audio production session.</p></div>}
      <canvas ref={canvasRef} className="ts-hidden-canvas" /><p className="ts-notice" role="status">{notice}</p></section>}
    {workspace === 'artwork' && <section className="ts-panel"><div className="ts-heading"><div><small>RELEASE ASSETS</small><h1>Artwork & Thumbnails</h1><p>Prepare cover artwork and thumbnails with TIKORA's existing photo editor.</p></div><label className="ts-upload">Import artwork<input type="file" accept="image/*" multiple onChange={event => { setArtworkFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = '' }} /></label></div>
      {ArtworkEditorComponent ? <ArtworkEditorComponent files={artworkFiles} onExport={(index, file) => { void saveFile(file, file.name); setNotice('Edited artwork saved.') }} onNotice={setNotice} /> : <div className="ts-empty"><strong>Artwork editor unavailable</strong><p>The host application did not provide its existing photo editor.</p></div>}
      <p className="ts-notice" role="status">{notice}</p></section>}
    {workspace === 'sounds' && <section className="ts-panel"><div className="ts-heading"><div><small>VERIFIED TIKORA ASSETS</small><h1>Sound Library</h1><p>Browse the existing authenticated TIKORA audio catalogue, including instrument and Jamaican/Caribbean sound categories.</p></div></div>{AudioLibraryComponent && session ? <AudioLibraryComponent session={session} /> : <div className="ts-empty"><strong>Sound library requires your TIKORA session</strong><p>Sign in to browse verified audio assets and previews.</p></div>}</section>}
    {workspace === 'room' && <StudioRoomViewer onOpenMusic={() => setWorkspace('music')} />}
    {workspace === 'learn' && <section className="ts-panel"><div className="ts-heading"><div><small>LEARNING</small><h1>TIKORA Studio Courses</h1><p>Original guided lessons for recording, composition, production, mixing, mastering and release delivery. Progress is saved locally in this browser.</p></div>{onOpenAcademy && <button type="button" onClick={onOpenAcademy}>Open TIKORA Academy</button>}</div><div className="ts-course-layout"><aside className="ts-course-list">{STUDIO_COURSES.map((course, index) => { const done = course.lessons.filter((_, lessonIndex) => completedLessons.includes(course.id + ':' + lessonIndex)).length; return <button type="button" key={course.id} className={selectedCourseId === course.id ? 'active' : ''} onClick={() => { setSelectedCourseId(course.id); setSelectedLessonIndex(0) }}><small>COURSE {String(index + 1).padStart(2, '0')} · {course.level}</small><strong>{course.title}</strong><span>{done}/{course.lessons.length} lessons complete</span></button> })}</aside><div className="ts-course-content"><div className="ts-course-intro"><small>{selectedCourse.level} · {selectedCourse.lessons.length} lessons</small><h2>{selectedCourse.title}</h2><p>{selectedCourse.summary}</p></div><div className="ts-course-lesson-nav">{selectedCourse.lessons.map((lesson, index) => <button type="button" key={lesson.title} className={selectedLessonIndex === index ? 'active' : ''} onClick={() => setSelectedLessonIndex(index)}><span>{completedLessons.includes(selectedCourse.id + ':' + index) ? '✓' : String(index + 1).padStart(2, '0')}</span>{lesson.title}</button>)}</div><article className="ts-lesson"><div className="ts-lesson-meta"><small>LESSON {selectedLessonIndex + 1} · {selectedLesson.duration}</small><strong>{selectedLesson.title}</strong></div><h3>Learning objective</h3><p>{selectedLesson.objective}</p><h3>Lesson</h3><ol>{selectedLesson.lesson.map((paragraph, index) => <li key={index}>{paragraph}</li>)}</ol><h3>Practical exercise</h3><p>{selectedLesson.exercise}</p><button type="button" onClick={() => setCompletedLessons(current => current.includes(selectedCourse.id + ':' + selectedLessonIndex) ? current.filter(item => item !== selectedCourse.id + ':' + selectedLessonIndex) : [...current, selectedCourse.id + ':' + selectedLessonIndex])}>{completedLessons.includes(selectedCourse.id + ':' + selectedLessonIndex) ? 'Mark lesson incomplete' : 'Mark lesson complete'}</button>{selectedLessonIndex < selectedCourse.lessons.length - 1 && <button type="button" onClick={() => setSelectedLessonIndex(index => Math.min(selectedCourse.lessons.length - 1, index + 1))}>Next lesson</button>}</article></div></div></section>}
  </main>
}
