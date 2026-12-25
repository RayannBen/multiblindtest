import { useEffect, useRef, useState } from 'react'
import { AudioEngine, MAX_TRACKS, MIN_DB, type Level, type Track } from './audioEngine'

// Ce qu'il faut pour annuler la suppression d'une piste
type Removal = {
  track: Track
  team: string | null // équipe qui avait reçu le point (null = sans point)
  volume: number
  startOffset: number
  wasSolo: boolean
}

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

// Position (0 à 100 %) d'une valeur en dB sur la jauge
const dbToPercent = (db: number) => ((db - MIN_DB) / -MIN_DB) * 100

// Jauge de niveau façon Premiere : vert → jaune → rouge, avec repère de crête
function LevelMeter({ level, active }: { level: Level; active: boolean }) {
  return (
    <div
      style={{
        position: 'relative',
        flex: 1,
        height: 10,
        borderRadius: 2,
        overflow: 'hidden',
        opacity: active ? 1 : 0.3,
        // -60 dB à 0 dB : vert jusqu'à -18, jaune jusqu'à -6, rouge au-delà
        background:
          'linear-gradient(to right, #2ecc71 0%, #2ecc71 70%, #f1c40f 70%, #f1c40f 90%, #e74c3c 90%, #e74c3c 100%)',
      }}
    >
      {/* Masque sombre qui recouvre la partie non atteinte */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          right: 0,
          width: `${100 - dbToPercent(level.rmsDb)}%`,
          background: '#222',
        }}
      />
      {/* Repère de crête */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          width: 2,
          left: `calc(${dbToPercent(level.peakHoldDb)}% - 2px)`,
          background: '#fff',
        }}
      />
    </div>
  )
}

const ALL_TEAMS = ['A', 'B', 'C', 'D', 'E']

// Écran de départ : choix du nombre d'équipes
function TeamSetup({ onStart }: { onStart: (teamCount: number) => void }) {
  const [count, setCount] = useState(3)
  return (
    <main style={{ padding: 24, fontFamily: 'sans-serif', maxWidth: 720 }}>
      <h1>Multi Blindtest</h1>
      <p>Combien d'équipes jouent ?</p>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
        {[2, 3, 4, 5].map((n) => (
          <button
            key={n}
            onClick={() => setCount(n)}
            style={{
              width: 48,
              height: 48,
              fontSize: 20,
              fontWeight: 'bold',
              background: n === count ? '#3498db' : undefined,
              color: n === count ? '#fff' : undefined,
            }}
          >
            {n}
          </button>
        ))}
      </div>
      <button onClick={() => onStart(count)} style={{ fontSize: 16, padding: '8px 16px' }}>
        Commencer
      </button>
    </main>
  )
}

function Game({ teamCount }: { teamCount: number }) {
  // Le moteur audio est créé une seule fois et conservé entre les rendus
  const engine = useRef<AudioEngine | null>(null)
  if (!engine.current) engine.current = new AudioEngine()
  const e = engine.current

  const teams = ALL_TEAMS.slice(0, teamCount)
  const [scores, setScores] = useState<Record<string, number>>(
    Object.fromEntries(teams.map((team) => [team, 0])),
  )
  // Piste qu'on est en train de supprimer : on attend de savoir quelle équipe l'a trouvée
  const [pendingId, setPendingId] = useState<string | null>(null)

  const [tracks, setTracks] = useState<Track[]>([])
  const [history, setHistory] = useState<Removal[]>([]) // suppressions annulables, la dernière en fin de liste
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set()) // titres affichés
  const [notice, setNotice] = useState('')
  const [activeIds, setActiveIds] = useState<Set<string>>(new Set())
  const [volumes, setVolumes] = useState<Record<string, number>>({})
  const [soloIds, setSoloIds] = useState<Set<string>>(new Set())
  const [paused, setPaused] = useState(false)
  // Piste en cours de déplacement au slider : on affiche la valeur tirée par
  // l'utilisateur et on ne déplace réellement le son qu'au relâchement
  const [seeking, setSeeking] = useState<{ id: string; value: number } | null>(null)
  const [, setTick] = useState(0) // force un rafraîchissement pour la progression

  // Rafraîchit l'affichage de la progression pendant la lecture
  useEffect(() => {
    if (activeIds.size === 0 || paused) return
    const timer = setInterval(() => setTick((t) => t + 1), 50)
    return () => clearInterval(timer)
  }, [activeIds, paused])

  // Charge les fichiers dans les numéros de piste libres (1 à MAX_TRACKS)
  async function handleFiles(files: File[]) {
    const used = new Set(tracks.map((t) => t.slot))
    const freeSlots = Array.from({ length: MAX_TRACKS }, (_, i) => i + 1).filter(
      (s) => !used.has(s),
    )
    const accepted = files.slice(0, freeSlots.length)
    setNotice(
      files.length > accepted.length
        ? `Maximum ${MAX_TRACKS} pistes : ${files.length - accepted.length} fichier(s) ignoré(s).`
        : '',
    )
    const loaded = await Promise.all(accepted.map((f, i) => e.loadFile(f, freeSlots[i])))
    setTracks((prev) => [...prev, ...loaded].sort((a, b) => a.slot - b.slot))
  }

  const allRevealed = tracks.length > 0 && tracks.every((t) => revealedIds.has(t.id))

  // Affiche tous les titres d'un coup, ou les masque tous si tout est déjà affiché
  function toggleRevealAll() {
    setRevealedIds(allRevealed ? new Set() : new Set(tracks.map((t) => t.id)))
  }

  function toggleReveal(id: string) {
    setRevealedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function activate(list: Track[]) {
    list.forEach((t) => e.start(t))
    // Le navigateur exige un clic avant de jouer du son : on reprend ici
    if (!paused) await e.resumeAll()
    setActiveIds(new Set(tracks.filter((t) => e.isPlaying(t.id)).map((t) => t.id)))
  }

  function deactivate(list: Track[]) {
    list.forEach((t) => e.stop(t.id))
    setActiveIds(new Set(tracks.filter((t) => e.isPlaying(t.id)).map((t) => t.id)))
  }

  function toggleTrack(track: Track) {
    if (e.isPlaying(track.id)) deactivate([track])
    else activate([track])
  }

  const allActive = tracks.length > 0 && activeIds.size === tracks.length

  function toggleAll() {
    if (allActive) deactivate(tracks)
    else activate(tracks)
  }

  // Les pistes actives repartent à 20 s (les volumes ne changent pas)
  function resetAll() {
    e.reset(tracks)
    setTick((t) => t + 1) // rafraîchit aussi les pistes coupées
  }

  // Appelé quand l'utilisateur relâche le slider de progression
  function commitSeek(track: Track, seconds: number) {
    e.seek(track, seconds)
    setSeeking(null)
    setTick((t) => t + 1)
  }

  function toggleSolo(track: Track) {
    e.toggleSolo(track.id)
    setSoloIds(new Set(tracks.filter((t) => e.isSolo(t.id)).map((t) => t.id)))
  }

  function clearSolos() {
    e.clearSolos()
    setSoloIds(new Set())
  }

  function removeTrack(track: Track) {
    e.remove(track.id)
    const remaining = tracks.filter((t) => t.id !== track.id)
    setTracks(remaining)
    setSoloIds(new Set(remaining.filter((t) => e.isSolo(t.id)).map((t) => t.id)))
    setActiveIds(new Set(remaining.filter((t) => e.isPlaying(t.id)).map((t) => t.id)))
    setVolumes((prev) => {
      const { [track.id]: _removed, ...rest } = prev
      return rest
    })
  }

  // Clic sur 🗑 : on coupe la piste et on demande quelle équipe l'a trouvée
  function askWinner(track: Track) {
    deactivate([track])
    setPendingId(track.id)
  }

  // team = équipe qui marque +1, ou null pour supprimer sans attribuer de point
  function finishRemoval(track: Track, team: string | null) {
    // On note l'état de la piste avant de la supprimer, pour pouvoir l'annuler
    setHistory((h) => [
      ...h,
      {
        track,
        team,
        volume: e.getVolume(track.id),
        startOffset: e.getStartOffset(track),
        wasSolo: e.isSolo(track.id),
      },
    ])
    if (team) setScores((prev) => ({ ...prev, [team]: prev[team] + 1 }))
    setPendingId(null)
    removeTrack(track)
  }

  // Remet la dernière piste supprimée (coupée, avec ses réglages) et retire son point
  function undoRemoval() {
    const last = history[history.length - 1]
    if (!last || tracks.length >= MAX_TRACKS) return
    const { track, team, volume, startOffset, wasSolo } = last

    // Si un autre fichier a pris son numéro entre-temps, on prend le premier libre
    const used = new Set(tracks.map((t) => t.slot))
    const slot = used.has(track.slot)
      ? Array.from({ length: MAX_TRACKS }, (_, i) => i + 1).find((s) => !used.has(s))!
      : track.slot
    const restored = { ...track, slot }

    e.setVolume(track.id, volume)
    e.seek(restored, startOffset)
    if (wasSolo) e.toggleSolo(track.id)

    setVolumes((prev) => ({ ...prev, [track.id]: volume }))
    setTracks((prev) => [...prev, restored].sort((a, b) => a.slot - b.slot))
    setSoloIds(new Set([...tracks, restored].filter((t) => e.isSolo(t.id)).map((t) => t.id)))
    if (team) setScores((prev) => ({ ...prev, [team]: Math.max(0, prev[team] - 1) }))
    setHistory((h) => h.slice(0, -1))
  }

  // Correction manuelle d'un score (+1 / −1), sans descendre sous 0
  function adjustScore(team: string, delta: number) {
    setScores((prev) => ({ ...prev, [team]: Math.max(0, prev[team] + delta) }))
  }

  function changeVolume(id: string, value: number) {
    e.setVolume(id, value)
    setVolumes((prev) => ({ ...prev, [id]: value }))
  }

  async function togglePause() {
    if (paused) await e.resumeAll()
    else await e.pauseAll()
    setPaused(!paused)
  }

  const masterLevel = e.getMasterLevel()
  const limiterReduction = e.getLimiterReduction()

  return (
    <main style={{ padding: 24, fontFamily: 'sans-serif', maxWidth: 720 }}>
      <h1>Multi Blindtest</h1>

      {/* Scores : les équipes gardent toujours leur place (A, B, C…) */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
        {teams.map((team) => {
          const best = Math.max(...teams.map((t) => scores[t]))
          return (
            <div
              key={team}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '6px 10px',
                border: '1px solid #888',
                borderRadius: 8,
                background: scores[team] === best && best > 0 ? '#f1c40f33' : undefined,
              }}
            >
              <strong>Équipe {team}</strong>
              <button onClick={() => adjustScore(team, -1)} title="Retirer 1 point">
                −
              </button>
              <span style={{ fontSize: 20, fontWeight: 'bold', minWidth: 24, textAlign: 'center' }}>
                {scores[team]}
              </span>
              <button onClick={() => adjustScore(team, 1)} title="Ajouter 1 point">
                +
              </button>
            </div>
          )
        })}
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <input
          type="file"
          accept="audio/mpeg"
          multiple
          disabled={tracks.length >= MAX_TRACKS}
          onChange={(ev) => {
            // On copie la liste avant de vider le champ, pour pouvoir rechoisir les mêmes fichiers
            const files = Array.from(ev.target.files ?? [])
            ev.target.value = ''
            handleFiles(files)
          }}
        />
        <span style={{ fontSize: 13, opacity: 0.7 }}>
          {tracks.length} / {MAX_TRACKS} pistes
        </span>
      </div>
      {notice && <p style={{ color: '#e67e22', margin: '8px 0 0' }}>{notice}</p>}

      {/* Sortie générale : ce qui sort vraiment des haut-parleurs, après le limiteur */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
        <span style={{ fontSize: 13, width: 100 }}>Sortie générale</span>
        <LevelMeter level={masterLevel} active />
        <span
          style={{
            fontSize: 12,
            width: 150,
            textAlign: 'right',
            color: limiterReduction < -0.5 ? '#e74c3c' : undefined,
          }}
          title="Le limiteur écrase les pics pour éviter la saturation quand plusieurs pistes se cumulent"
        >
          {limiterReduction < -0.5
            ? `Limiteur : ${limiterReduction.toFixed(1)} dB`
            : `${masterLevel.rmsDb.toFixed(1)} dB`}
        </span>
      </div>

      <div style={{ margin: '16px 0', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={toggleAll} disabled={tracks.length === 0}>
          {allActive ? 'Tout désactiver' : 'Tout activer'}
        </button>
        <button onClick={resetAll} disabled={tracks.length === 0}>
          ↺ Réinitialiser
        </button>
        <button onClick={toggleRevealAll} disabled={tracks.length === 0}>
          {allRevealed ? '🙈 Masquer les titres' : '👁 Voir les titres'}
        </button>
        <button onClick={clearSolos} disabled={soloIds.size === 0}>
          Désactiver les solos
        </button>
        <button
          onClick={undoRemoval}
          disabled={history.length === 0 || tracks.length >= MAX_TRACKS}
          title={
            tracks.length >= MAX_TRACKS
              ? `Déjà ${MAX_TRACKS} pistes : supprime-en une avant d'annuler`
              : 'Remet la dernière piste supprimée et retire son point'
          }
        >
          ↶ Annuler la dernière suppression
        </button>
        <button onClick={togglePause} disabled={activeIds.size === 0}>
          {paused ? '▶ Reprendre' : '⏸ Pause'}
        </button>
      </div>

      <ul style={{ listStyle: 'none', padding: 0 }}>
        {tracks.map((t) => {
          const active = activeIds.has(t.id)
          const position = seeking?.id === t.id ? seeking.value : e.getPosition(t)
          const duration = t.buffer.duration
          const level = e.getLevel(t.id)
          const revealed = revealedIds.has(t.id)

          // Piste en cours de suppression : on remplace la ligne par le choix de l'équipe
          if (pendingId === t.id) {
            return (
              <li
                key={t.id}
                style={{
                  margin: '14px 0',
                  display: 'flex',
                  gap: 8,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ flex: 1, minWidth: 160 }}>
                  <strong>{t.name}</strong> — qui l'a trouvée ?
                </span>
                {teams.map((team) => (
                  <button
                    key={team}
                    onClick={() => finishRemoval(t, team)}
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      fontWeight: 'bold',
                      fontSize: 18,
                    }}
                  >
                    {team}
                  </button>
                ))}
                <button onClick={() => finishRemoval(t, null)}>Sans point</button>
                <button onClick={() => setPendingId(null)}>Annuler</button>
              </li>
            )
          }

          return (
            <li key={t.id} style={{ margin: '14px 0' }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                <button onClick={() => toggleTrack(t)} style={{ width: 110 }}>
                  {active ? 'Désactiver' : 'Activer'}
                </button>
                <span style={{ flex: 1, opacity: active ? 1 : 0.5 }}>
                  {revealed ? t.name : `Piste ${t.slot}`}
                </span>
                <button
                  onClick={() => toggleReveal(t.id)}
                  title={revealed ? 'Masquer le titre' : 'Révéler le titre'}
                >
                  {revealed ? '🙈' : '👁'}
                </button>
                <button
                  onClick={() => toggleSolo(t)}
                  title="Solo : n'écouter que les pistes en solo"
                  style={{
                    fontWeight: 'bold',
                    background: soloIds.has(t.id) ? '#f1c40f' : undefined,
                    color: soloIds.has(t.id) ? '#000' : undefined,
                  }}
                >
                  S
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={volumes[t.id] ?? 1}
                  onChange={(ev) => changeVolume(t.id, Number(ev.target.value))}
                  title="Volume"
                  style={{ width: 120 }}
                />
                <button onClick={() => askWinner(t)} title="Piste trouvée / à supprimer">
                  🗑
                </button>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                <input
                  type="range"
                  min={0}
                  max={duration}
                  step={0.1}
                  value={position}
                  onChange={(ev) => setSeeking({ id: t.id, value: Number(ev.target.value) })}
                  onPointerUp={(ev) => commitSeek(t, Number(ev.currentTarget.value))}
                  onKeyUp={(ev) => commitSeek(t, Number(ev.currentTarget.value))}
                  title="Position"
                  style={{ flex: 1, opacity: active ? 1 : 0.5 }}
                />
                <span style={{ fontSize: 12, width: 90, textAlign: 'right' }}>
                  {formatTime(position)} / {formatTime(duration)}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
                <LevelMeter level={level} active={active} />
                <span style={{ fontSize: 12, width: 90, textAlign: 'right' }}>
                  {active ? `${level.rmsDb.toFixed(1)} dB` : '— dB'}
                </span>
              </div>
            </li>
          )
        })}
      </ul>
    </main>
  )
}

function App() {
  const [teamCount, setTeamCount] = useState<number | null>(null)
  if (teamCount === null) return <TeamSetup onStart={setTeamCount} />
  return <Game teamCount={teamCount} />
}

export default App
