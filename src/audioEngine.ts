// Moteur audio : joue plusieurs pistes en même temps avec la Web Audio API.
// Chaque piste = un fichier MP3 décodé en mémoire, lu en boucle,
// à partir de START_OFFSET secondes, avec son propre volume.

export const START_OFFSET = 20 // secondes

export type Track = {
  id: string
  name: string // nom du fichier, sans l'extension
  buffer: AudioBuffer
  slot: number // numéro de la piste (1 à MAX_TRACKS), affiché à la place du titre
  libId: string // morceau de la bibliothèque dont elle provient
}

export const MAX_TRACKS = 6

export type Level = {
  rmsDb: number // niveau moyen (ce qu'on perçoit), en dBFS : 0 = maximum, -60 = quasi silence
  peakHoldDb: number // crête récente, qui redescend lentement
}

export const MIN_DB = -60

// Ce qu'il faut pour mesurer un niveau sonore (une piste, ou la sortie générale)
type Meter = {
  analyser: AnalyserNode
  samples: Float32Array<ArrayBuffer>
  peakHold: number
  peakHoldAt: number
}

type PlayingTrack = Meter & {
  soloGain: GainNode // 1 = audible, 0 = coupée par le mode solo
  source: AudioBufferSourceNode
  startedAt: number // ctx.currentTime au démarrage
  offset: number // position de départ dans le morceau
}

export class AudioEngine {
  private ctx = new AudioContext()
  private playing = new Map<string, PlayingTrack>()
  private gains = new Map<string, GainNode>()
  private volumes = new Map<string, number>() // 0 à 1, mémorisé même piste coupée
  private startOffsets = new Map<string, number>() // points de départ choisis au slider
  private solos = new Set<string>() // pistes en solo

  // Sortie générale : pistes → limiteur → jauge générale → haut-parleurs.
  // Le limiteur évite que la somme de plusieurs pistes ne sature.
  private limiter = this.ctx.createDynamicsCompressor()
  private masterMeter: Meter

  constructor() {
    this.limiter.threshold.value = -2 // dB : au-dessus, le niveau est écrasé
    this.limiter.knee.value = 0
    this.limiter.ratio.value = 20
    this.limiter.attack.value = 0.002
    this.limiter.release.value = 0.15
    this.masterMeter = this.createMeter()
    this.limiter.connect(this.masterMeter.analyser)
    this.masterMeter.analyser.connect(this.ctx.destination)
  }

  private createMeter(): Meter {
    const analyser = this.ctx.createAnalyser()
    analyser.fftSize = 2048
    return {
      analyser,
      samples: new Float32Array(analyser.fftSize),
      peakHold: MIN_DB,
      peakHoldAt: 0,
    }
  }

  // Décode un fichier MP3 en un Track prêt à jouer
  async loadFile(file: File, slot: number, libId: string): Promise<Track> {
    const data = await file.arrayBuffer()
    const buffer = await this.ctx.decodeAudioData(data)
    return {
      id: crypto.randomUUID(),
      name: file.name.replace(/\.mp3$/i, ''),
      buffer,
      slot,
      libId,
    }
  }

  isPlaying(id: string) {
    return this.playing.has(id)
  }

  getVolume(id: string) {
    return this.volumes.get(id) ?? 1
  }

  setVolume(id: string, value: number) {
    this.volumes.set(id, value)
    const gain = this.gains.get(id)
    if (gain) gain.gain.value = value
  }

  // Une piste est audible s'il n'y a aucun solo, ou si elle fait partie des solos
  private isAudible(id: string) {
    return this.solos.size === 0 || this.solos.has(id)
  }

  isSolo(id: string) {
    return this.solos.has(id)
  }

  toggleSolo(id: string) {
    if (this.solos.has(id)) this.solos.delete(id)
    else this.solos.add(id)
    for (const [playingId, p] of this.playing) {
      p.soloGain.gain.value = this.isAudible(playingId) ? 1 : 0
    }
  }

  clearSolos() {
    this.solos.clear()
    for (const p of this.playing.values()) p.soloGain.gain.value = 1
  }

  // Point de départ de la piste : celui choisi au slider, sinon START_OFFSET
  // (ou le début si le morceau est plus court)
  getStartOffset(track: Track) {
    return (
      this.startOffsets.get(track.id) ??
      (track.buffer.duration > START_OFFSET ? START_OFFSET : 0)
    )
  }

  // Déplace la lecture à `seconds`. Sur une piste coupée, cela règle
  // l'endroit où elle démarrera à la prochaine activation.
  seek(track: Track, seconds: number) {
    this.startOffsets.set(track.id, seconds)
    if (this.playing.has(track.id)) {
      this.stop(track.id)
      this.start(track)
    }
  }

  // Démarre une piste à son point de départ, en boucle
  start(track: Track) {
    if (this.playing.has(track.id)) return
    const gain = this.ctx.createGain()
    gain.gain.value = this.getVolume(track.id)
    // Chaîne : source → volume → analyseur (jauge) → solo → limiteur général
    // La jauge est avant le solo : elle continue de bouger sur les pistes
    // qu'on n'entend pas, ce qui permet de les égaliser quand même.
    const meter = this.createMeter()
    const soloGain = this.ctx.createGain()
    soloGain.gain.value = this.isAudible(track.id) ? 1 : 0
    gain.connect(meter.analyser)
    meter.analyser.connect(soloGain)
    soloGain.connect(this.limiter)
    this.gains.set(track.id, gain)

    const source = this.ctx.createBufferSource()
    source.buffer = track.buffer
    source.loop = true
    source.connect(gain)
    const offset = this.getStartOffset(track)
    source.start(0, offset)
    this.playing.set(track.id, {
      ...meter,
      soloGain,
      source,
      startedAt: this.ctx.currentTime,
      offset,
    })
  }

  // Remet les pistes en cours de lecture à START_OFFSET (les volumes sont conservés)
  reset(tracks: Track[]) {
    this.startOffsets.clear()
    for (const t of tracks) {
      const wasPlaying = this.playing.has(t.id)
      this.stop(t.id)
      if (wasPlaying) this.start(t)
    }
  }

  // Arrête tout et oublie tous les réglages de pistes (volumes, solos, points de départ).
  // Appelé quand on quitte une manche : l'AudioContext, lui, est conservé.
  releaseAll() {
    for (const id of [...this.playing.keys()]) this.stop(id)
    this.volumes.clear()
    this.startOffsets.clear()
    this.solos.clear()
    // Si on quittait en pause, la manche suivante ne doit pas rester muette
    void this.ctx.resume().catch(() => {})
  }

  // Supprime définitivement une piste (arrêt + oubli de son volume)
  remove(id: string) {
    this.stop(id)
    if (this.solos.has(id)) this.toggleSolo(id)
    this.volumes.delete(id)
    this.startOffsets.delete(id)
  }

  stop(id: string) {
    const p = this.playing.get(id)
    if (!p) return
    p.source.stop()
    p.source.disconnect()
    p.analyser.disconnect()
    p.soloGain.disconnect()
    this.gains.get(id)?.disconnect()
    this.gains.delete(id)
    this.playing.delete(id)
  }

  // Position actuelle (en secondes) dans le morceau. Si la piste est coupée,
  // renvoie son point de départ. ctx.currentTime est figé pendant la pause,
  // donc la position l'est aussi.
  getPosition(track: Track) {
    const p = this.playing.get(track.id)
    if (!p) return this.getStartOffset(track)
    const elapsed = this.ctx.currentTime - p.startedAt
    return (p.offset + elapsed) % track.buffer.duration
  }

  // Niveau sonore actuel de la piste (mesuré après le réglage de volume)
  getLevel(id: string): Level {
    const p = this.playing.get(id)
    if (!p) return { rmsDb: MIN_DB, peakHoldDb: MIN_DB }
    return this.measure(p)
  }

  // Niveau de la sortie générale, après le limiteur (ce qui sort vraiment)
  getMasterLevel(): Level {
    return this.measure(this.masterMeter)
  }

  // Réduction appliquée par le limiteur, en dB (0 = il n'intervient pas)
  getLimiterReduction() {
    return this.limiter.reduction
  }

  private measure(m: Meter): Level {
    m.analyser.getFloatTimeDomainData(m.samples)
    let sumSquares = 0
    let peak = 0
    for (const s of m.samples) {
      sumSquares += s * s
      peak = Math.max(peak, Math.abs(s))
    }
    const toDb = (v: number) => (v > 0 ? Math.max(MIN_DB, 20 * Math.log10(v)) : MIN_DB)
    const rmsDb = toDb(Math.sqrt(sumSquares / m.samples.length))
    const peakDb = toDb(peak)

    // Repère de crête : on garde le maximum 1,5 s, puis il redescend
    const now = performance.now()
    if (peakDb >= m.peakHold || now - m.peakHoldAt > 1500) {
      m.peakHold = peakDb
      m.peakHoldAt = now
    }
    return { rmsDb, peakHoldDb: m.peakHold }
  }

  // Pause / reprise de toutes les pistes d'un coup, parfaitement synchronisées
  async pauseAll() {
    await this.ctx.suspend()
  }

  async resumeAll() {
    await this.ctx.resume()
  }
}
