import { useEffect, useRef, useState } from 'react'

const MODEL_URL = 'https://raw.githubusercontent.com/ravaunrichards/Tikora_Original_Assets/main/assets/creator-studio/generated/studio-room/tikora-studio-room.glb'
const POSTER_URL = 'https://raw.githubusercontent.com/ravaunrichards/Tikora_Original_Assets/main/assets/creator-studio/generated/studio-room/tikora-studio-room-preview.png'
const MODEL_VIEWER_SCRIPT = 'https://ajax.googleapis.com/ajax/libs/model-viewer/4.4.0/model-viewer.min.js'

type Props = { onOpenMusic: () => void }

export default function StudioRoomViewer({ onOpenMusic }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'fallback'>('loading')

  useEffect(() => {
    let active = true
    let viewer: HTMLElement | null = null
    const root = host.current
    if (!root) return

    const poster = document.createElement('img')
    poster.src = POSTER_URL
    poster.alt = 'Original TIKORA recording and mixing room 3D render'
    poster.className = 'ts-room-poster'
    poster.onerror = () => { poster.style.display = 'none' }
    root.replaceChildren(poster)

    const mountViewer = () => {
      if (!active || !root) return
      viewer = document.createElement('model-viewer')
      viewer.setAttribute('src', MODEL_URL)
      viewer.setAttribute('poster', POSTER_URL)
      viewer.setAttribute('alt', 'Interactive 3D TIKORA music recording and mixing room with console, monitors, keyboard, microphone and acoustic treatment')
      viewer.setAttribute('camera-controls', '')
      viewer.setAttribute('auto-rotate', '')
      viewer.setAttribute('touch-action', 'pan-y')
      viewer.setAttribute('shadow-intensity', '1.15')
      viewer.setAttribute('exposure', '1.05')
      viewer.setAttribute('environment-image', 'neutral')
      viewer.setAttribute('camera-orbit', '25deg 72deg 11m')
      viewer.setAttribute('min-camera-orbit', 'auto 20deg 5m')
      viewer.setAttribute('max-camera-orbit', 'auto 105deg 20m')
      viewer.setAttribute('interaction-prompt', 'auto')
      viewer.setAttribute('loading', 'eager')
      viewer.style.width = '100%'
      viewer.style.height = 'min(72vh, 720px)'
      viewer.style.display = 'block'
      viewer.style.background = 'radial-gradient(ellipse at 50% 35%, #26394a 0%, #101722 65%, #090e15 100%)'
      viewer.addEventListener('load', () => { if (active) setStatus('ready') }, { once: true })
      viewer.addEventListener('error', () => { if (active) setStatus('fallback') }, { once: true })
      root.replaceChildren(viewer)
    }

    if (customElements.get('model-viewer')) mountViewer()
    else {
      let script = document.querySelector<HTMLScriptElement>('script[data-tikora-model-viewer]')
      if (!script) {
        script = document.createElement('script')
        script.type = 'module'
        script.src = MODEL_VIEWER_SCRIPT
        script.dataset.tikoraModelViewer = 'true'
        document.head.appendChild(script)
      }
      const loaded = () => mountViewer()
      const failed = () => { if (active) setStatus('fallback') }
      script.addEventListener('load', loaded, { once: true })
      script.addEventListener('error', failed, { once: true })
      if (customElements.get('model-viewer')) mountViewer()
    }
    return () => {
      active = false
      if (viewer) viewer.remove()
    }
  }, [])

  return <section className="ts-panel ts-room-panel">
    <div className="ts-heading">
      <div><small>ORIGINAL TIKORA 3D ASSET</small><h1>Recording & Mixing Room</h1><p>Explore the original TIKORA room model. Drag to orbit, pinch or scroll to zoom, and use the controls below to return to production.</p></div>
      <button type="button" onClick={onOpenMusic}>Open Music Production</button>
    </div>
    <div className="ts-room-viewer" ref={host} aria-label="Interactive 3D TIKORA Studio room" />
    <div className="ts-room-status" aria-live="polite">{status === 'ready' ? 'Interactive 3D model loaded. Drag to rotate and use pinch or scroll to zoom.' : status === 'loading' ? 'Loading the interactive 3D room. A rendered preview is shown while it loads.' : 'Interactive model could not load in this browser or network. The rendered room preview remains available.'}</div>
    <div className="ts-room-meta"><span>Editable Blender source</span><a href="https://github.com/ravaunrichards/Tikora_Original_Assets/blob/main/assets/creator-studio/generated/studio-room/tikora-studio-room.blend" target="_blank" rel="noreferrer">Open .blend source</a><span>GLB model · 4.3 MB</span><a href={MODEL_URL} target="_blank" rel="noreferrer">Open GLB asset</a></div>
  </section>
}
