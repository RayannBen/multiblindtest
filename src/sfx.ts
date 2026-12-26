// Sound design : tous les sons sont synthétisés (aucun fichier), style arcade années 80.
// Ils passent par leur propre contexte audio, séparé du moteur des pistes.

type Wave = OscillatorType

let ctx: AudioContext | null = null
let muted = localStorage.getItem('multiblindtest.muted') === '1'

function audio() {
  if (!ctx) ctx = new AudioContext()
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  return ctx
}

// Une note : fréquence (avec glissando optionnel), enveloppe courte
function tone(freq: number, at: number, dur: number, type: Wave = 'square', vol = 0.12, slideTo?: number) {
  const c = audio()
  const t0 = c.currentTime + at
  const osc = c.createOscillator()
  const g = c.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t0)
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur)
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(vol, t0 + 0.01)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  osc.connect(g).connect(c.destination)
  osc.start(t0)
  osc.stop(t0 + dur + 0.05)
}

// Souffle de bruit filtré (whoosh)
function noise(at: number, dur: number, from: number, to: number, vol = 0.1) {
  const c = audio()
  const t0 = c.currentTime + at
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate)
  const data = buf.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  const src = c.createBufferSource()
  src.buffer = buf
  const f = c.createBiquadFilter()
  f.type = 'bandpass'
  f.Q.value = 2
  f.frequency.setValueAtTime(from, t0)
  f.frequency.exponentialRampToValueAtTime(to, t0 + dur)
  const g = c.createGain()
  g.gain.setValueAtTime(0.0001, t0)
  g.gain.exponentialRampToValueAtTime(vol, t0 + dur * 0.4)
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)
  src.connect(f).connect(g).connect(c.destination)
  src.start(t0)
}

const N = { C4: 261.6, E4: 329.6, G4: 392, C5: 523.3, D5: 587.3, E5: 659.3, G5: 784, C6: 1046.5 }

export type Sfx = 'roundStart' | 'roundEnd' | 'found' | 'delete' | 'undo' | 'victory' | 'tick'

const sounds: Record<Sfx, () => void> = {
  // Montée dramatique + coup de cymbale
  roundStart() {
    noise(0, 0.9, 300, 5000, 0.12)
    tone(110, 0, 0.9, 'sawtooth', 0.08, 440)
    ;[N.C5, N.E5, N.G5, N.C6].forEach((f, i) => tone(f, 0.75 + i * 0.09, 0.25, 'square', 0.1))
  },
  // Petit jingle descendant : la manche est terminée
  roundEnd() {
    ;[N.G5, N.E5, N.C5, N.G4].forEach((f, i) => tone(f, i * 0.12, 0.22, 'triangle', 0.16))
    tone(N.C4, 0.5, 0.6, 'square', 0.08)
  },
  // Arpège montant : une piste trouvée
  found() {
    ;[N.C5, N.E5, N.G5, N.C6].forEach((f, i) => tone(f, i * 0.06, 0.18, 'square', 0.1))
  },
  delete() {
    tone(440, 0, 0.18, 'square', 0.08, 110)
  },
  undo() {
    tone(220, 0, 0.12, 'triangle', 0.12, 440)
  },
  tick() {
    tone(880, 0, 0.05, 'square', 0.05)
  },
  // Fanfare de victoire
  victory() {
    const seq: [number, number, number][] = [
      [N.C5, 0, 0.14],
      [N.C5, 0.16, 0.14],
      [N.C5, 0.32, 0.14],
      [N.E5, 0.5, 0.3],
      [N.D5, 0.85, 0.14],
      [N.E5, 1.02, 0.14],
      [N.G5, 1.2, 0.7],
    ]
    seq.forEach(([f, at, d]) => {
      tone(f, at, d, 'square', 0.11)
      tone(f / 2, at, d, 'triangle', 0.1)
    })
    ;[N.C5, N.E5, N.G5, N.C6].forEach((f) => tone(f, 1.2, 1.2, 'sawtooth', 0.04))
    noise(1.2, 1.2, 4000, 800, 0.07)
  },
}

export function playSfx(name: Sfx) {
  if (muted) return
  try {
    sounds[name]()
  } catch {
    // pas de son plutôt qu'un plantage
  }
}

export const isMuted = () => muted

export function setMuted(value: boolean) {
  muted = value
  localStorage.setItem('multiblindtest.muted', value ? '1' : '0')
}
