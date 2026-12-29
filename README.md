# TIKORA Studio

TIKORA Studio is the integrated professional music and media production workspace for TIKORA. It is opened from **More → Music & DJ → TIKORA Studio** and reuses the authenticated TIKORA session.

This repository is a source module consumed by the main TIKORA application. It is not a separately hosted application. Do not create a Render service, worker, database or login for this repository.

## Production references

The architecture is informed by workflows and capabilities found in Pro Tools, Cubase, FL Studio, Ableton Live, Logic Pro, Studio One, REAPER, Mixcraft, Bitwig, Reason, WaveLab, Ozone, RX, FabFilter, Waves, Kontakt, Omnisphere, Arturia, DaVinci Resolve, Premiere Pro, After Effects, Final Cut Pro, Dorico, Sibelius, MuseScore and DJ production tools. Research workflows and capabilities; never copy proprietary code, trademarks, commercial presets, protected assets or licensed sample libraries.

## Implemented browser-native capabilities

- Multitrack audio import and microphone recording where supported.
- Synchronized stereo playback, waveform overview, non-destructive per-track trim, timeline offset, fade-in/fade-out, gain, pan, mute, solo and three-band EQ.
- Master-bus dynamics compression, generated room reverb, delay sends and output limiting.
- Editable 16-step MIDI piano roll with 12 chromatic pitches, tempo, synth lead, bass, plucked-key and General MIDI-style electronic drum voices.
- Standard MIDI file import/export, General MIDI-style drum mapping, and MIDI-note persistence in local projects.
- Stereo 48 kHz 16-bit PCM WAV mixdown of imported audio and sequenced notes.
- Browser-local project save, reopen and delete using IndexedDB, including imported source blobs and track settings; portable project-bundle JSON import/export packages source audio and MIDI for transfer; structured ZIP export creates Session, Audio/Originals, Video/Source, Video/Soundtrack, Artwork/Source, MIDI and Lyrics folders with a README and session manifest.
- Separate music-video workspace that reuses TIKORA's existing video editor, adds a selectable song soundtrack or the current multitrack Studio mix alongside source audio and voiceover, and supports browser-capability-dependent MP4 or WebM output.
- Artwork/thumbnail workspace reusing TIKORA's existing photo editor.
- Authenticated TIKORA sound catalogue reuse.
- Eight original guided courses with 24 practical lessons, exercises, objectives and per-user browser-local completion progress.
- Dedicated songwriting and lyrics workspace with verse/chorus/bridge section helpers, project persistence and plain-text export.

## Known technical boundaries

This is a growing browser-based production foundation, not yet a full desktop DAW replacement. The current sequencer uses built-in oscillator voices; it does not yet host VST/AU/AAX plugins or sample-based virtual instruments. Also not yet implemented are full MIDI keyboard recording and editing, tempo-aware time-stretching, native ASIO/Core Audio/JACK device routing, advanced mastering and restoration processors, surround/multichannel mixdown, a complete multitrack video timeline, guaranteed MP4/H.264 encoding, layered graphic design, cloud-synced Studio projects, and cloud-synced course progress and Academy-wide course administration.

Browser-local projects are device/browser-specific. Back up exported audio and MIDI files separately. Unsupported operations must be reported rather than represented as working.

## Infrastructure boundary

The feature is compiled into the existing TIKORA frontend deployment. The 3D room viewer loads the original GLB and pinned model-viewer web component from their published static URLs; it falls back to the generated preview if the interactive viewer cannot load. It reuses the existing TIKORA authentication and existing media/photo/audio components. It does not add a Render service, worker, database, storage bucket, independent login or new production domain.
