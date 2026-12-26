import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { AudioEngine, MAX_TRACKS, MIN_DB, type Level, type Track } from './audioEngine'
import { displayName, type LibraryItem, type Round } from './library'

// Ce qu'il faut pour annuler la suppression d'une piste
type Removal = {
  track: Track
  team: string | null // équipe qui avait reçu le point (null = sans point)
  volume: number
  startOffset: number
  wasSolo: boolean
  batch: string // les pistes supprimées en même temps partagent la même valeur
}

import { isMuted, playSfx, setMuted } from './sfx'

// Écran de victoire : confettis, trophée et classement. Égalité = plusieurs vainqueurs.
function Victory({
  teams,
  scores,
  onClose,
}: {
  teams: string[]
  scores: Record<string, number>
  onClose: () => void
}) {
  const ranking = [...teams].sort((a, b) => scores[b] - scores[a])
  const best = scores[ranking[0]]
  const winners = ranking.filter((t) => scores[t] === best)
  const confetti = useMemo(
    () =>
      Array.from({ length: 70 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 2.5,
        dur: 2.5 + Math.random() * 2.5,
        color: ['var(--pink)', 'var(--cyan)', 'var(--yellow)', 'var(--green)'][i % 4],
        rot: Math.random() * 720,
      })),
    [],
  )
  return (
    <div className="victory-overlay" onClick={onClose}>
      {confetti.map((c, i) => (
        <i
          key={i}
          className="confetti"
          style={{
            left: `${c.left}%`,
            background: c.color,
            animationDelay: `${c.delay}s`,
            animationDuration: `${c.dur}s`,
            ['--rot' as string]: `${c.rot}deg`,
          }}
        />
      ))}
      <div className="victory-card" onClick={(ev) => ev.stopPropagation()}>
        <div className="trophy">🏆</div>
        <small>{best === 0 ? 'Aucun point marqué' : winners.length > 1 ? 'Égalité !' : 'Victoire !'}</small>
        <div className="victory-names">
          {(best === 0 ? [] : winners).map((t) => (
            <strong key={t} data-team={t} className="winner-name">
              Team {t}
            </strong>
          ))}
        </div>
        <div className="victory-score">{best} pts</div>
        <ol className="victory-rank">
          {ranking.map((t) => (
            <li key={t} data-team={t}>
              <span>Team {t}</span>
              <b>{scores[t]}</b>
            </li>
          ))}
        </ol>
        <button className="btn btn-pink btn-fill" onClick={onClose}>
          Fermer
        </button>
      </div>
    </div>
  )
}

function formatTime(seconds: number) {
  const m = Math.floor(seconds / 60)
  const s = Math.floor(seconds % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

// Position (0 à 100 %) d'une valeur en dB sur la jauge
const dbToPercent = (db: number) => ((db - MIN_DB) / -MIN_DB) * 100

// Jauge de niveau façon LED : vert → jaune → rose, avec repère de crête
function LevelMeter({ level, active }: { level: Level; active: boolean }) {
  return (
    <div className={`meter ${active ? '' : 'meter-off'}`}>
      {/* Masque sombre qui recouvre la partie non atteinte */}
      <div className="meter-mask" style={{ width: `${100 - dbToPercent(level.rmsDb)}%` }} />
      {/* Repère de crête (caché tant qu'il n'y a pas de son) */}
      {level.peakHoldDb > MIN_DB + 1 && (
        <div
          className="meter-peak"
          style={{ left: `calc(${dbToPercent(level.peakHoldDb)}% - 4px)` }}
        />
      )}
    </div>
  )
}

type GameProps = {
  engine: AudioEngine // partagé avec toute l'appli : un seul AudioContext
  teams: string[]
  scores: Record<string, number>
  setScores: Dispatch<SetStateAction<Record<string, number>>>
  round: Round
  roundNumber: number // à partir de 1
  roundCount: number
  library: LibraryItem[]
  // Mémorise (ou efface, avec null) le point de départ d'un morceau dans la manche
  onStartOffset: (libId: string, seconds: number | null) => void
  onGoRound: (delta: -1 | 1) => void
  hasNext: boolean
  onPrep: () => void
}

// Une manche en cours de jeu. Elle est recréée (key) à chaque changement de manche,
// ce qui remet à zéro les pistes, solos, volumes et l'historique d'annulation.
export function Game({
  engine: e,
  teams,
  scores,
  setScores,
  round,
  roundNumber,
  roundCount,
  library,
  onStartOffset,
  onGoRound,
  hasNext,
  onPrep,
}: GameProps) {
  // Piste qu'on est en train de supprimer : on attend de savoir quelle équipe l'a trouvée
  const [pendingId, setPendingId] = useState<string | null>(null)

  const [tracks, setTracks] = useState<Track[]>([])
  const [history, setHistory] = useState<Removal[]>([]) // suppressions annulables, la dernière en fin de liste
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set()) // titres affichés
  // Avancement du chargement des pistes de la manche (null = terminé)
  const [loading, setLoading] = useState<{ done: number; total: number } | null>({
    done: 0,
    total: round.entries.length,
  })
  const [missing, setMissing] = useState<string[]>([]) // fichiers introuvables ou illisibles
  const [activeIds, setActiveIds] = useState<Set<string>>(new Set())
  const [volumes, setVolumes] = useState<Record<string, number>>({})
  const [soloIds, setSoloIds] = useState<Set<string>>(new Set())
  const [paused, setPaused] = useState(false)
  const [intro, setIntro] = useState(round.entries.length > 0) // bandeau « MANCHE N »
  const [outro, setOutro] = useState(false) // bandeau « MANCHE TERMINÉE »
  const [victory, setVictory] = useState(false) // écran de victoire
  const [muted, setMutedState] = useState(isMuted())
  const hadTracks = useRef(false)
  const autoVictory = useRef(false)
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

  // Décode les pistes de la manche, une par une pour ménager la mémoire
  useEffect(() => {
    let cancelled = false
    const byId = new Map(library.map((it) => [it.id, it]))

    async function load() {
      const loaded: Track[] = []
      const lost: string[] = []
      for (const [i, entry] of round.entries.entries()) {
        const item = byId.get(entry.libId)
        if (!item) continue
        try {
          if (!item.file) throw new Error('fichier à recharger')
          const track = await e.loadFile(item.file, i + 1, item.id)
          if (cancelled) return
          if (entry.startOffset != null) e.seek(track, entry.startOffset)
          loaded.push(track)
        } catch {
          lost.push(displayName(item.fileName))
        }
        if (!cancelled) setLoading({ done: i + 1, total: round.entries.length })
      }
      if (cancelled) return
      setTracks(loaded)
      setMissing(lost)
      setLoading(null)
    }

    void e.resumeAll() // une pause de la manche précédente ne doit pas rendre celle-ci muette
    void load()
    return () => {
      cancelled = true
    }
    // Chargement une seule fois : la manche ne change pas (la clé du composant change à la place)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // En quittant la manche : on coupe tout et on oublie les réglages des pistes
  useEffect(() => () => e.releaseAll(), [e])

  const allRevealed = tracks.length > 0 && tracks.every((t) => revealedIds.has(t.id))

  // Affiche tous les titres d'un coup, ou les masque tous si tout est déjà affiché
  // Annonce de la manche à son ouverture
  useEffect(() => {
    if (!intro) return
    playSfx('roundStart')
    const t = window.setTimeout(() => setIntro(false), 2400)
    return () => window.clearTimeout(t)
  }, [intro])

  // Toutes les pistes sont parties : fin de manche (et victoire s'il n'y en a plus après)
  useEffect(() => {
    if (tracks.length > 0) hadTracks.current = true
    else if (hadTracks.current && !loading) {
      hadTracks.current = false
      setOutro(true)
      playSfx('roundEnd')
      const t = window.setTimeout(() => {
        setOutro(false)
        if (!hasNext && !autoVictory.current) {
          autoVictory.current = true
          setVictory(true)
          playSfx('victory')
        }
      }, 2000)
      return () => window.clearTimeout(t)
    }
  }, [tracks.length, loading, hasNext])

  function openVictory() {
    setVictory(true)
    playSfx('victory')
  }

  function toggleMute() {
    setMuted(!muted)
    setMutedState(!muted)
  }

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

  // Les pistes actives repartent à 20 s (les volumes ne changent pas)
  function resetAll() {
    e.reset(tracks)
    tracks.forEach((t) => onStartOffset(t.libId, null))
    setTick((t) => t + 1) // rafraîchit aussi les pistes coupées
  }

  // Appelé quand l'utilisateur relâche le slider de progression
  function commitSeek(track: Track, seconds: number) {
    e.seek(track, seconds)
    onStartOffset(track.libId, seconds)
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

  // Photographie l'état d'une piste (avant sa suppression) pour pouvoir la restaurer
  function snapshot(track: Track, team: string | null, batch: string): Removal {
    return {
      track,
      team,
      volume: e.getVolume(track.id),
      startOffset: e.getStartOffset(track),
      wasSolo: e.isSolo(track.id),
      batch,
    }
  }

  // team = équipe qui marque +1, ou null pour supprimer sans attribuer de point
  function finishRemoval(track: Track, team: string | null) {
    // L'état doit être lu AVANT la suppression (removeTrack efface volume, solo…)
    const saved = snapshot(track, team, crypto.randomUUID())
    setHistory((h) => [...h, saved])
    if (team) setScores((prev) => ({ ...prev, [team]: prev[team] + 1 }))
    playSfx(team ? 'found' : 'delete')
    setPendingId(null)
    removeTrack(track)
  }

  // Supprime toutes les pistes d'un coup, sans point. Un seul « Annuler » les remet toutes.
  function removeAll() {
    if (tracks.length === 0) return
    playSfx('delete')
    const batch = crypto.randomUUID()
    const saved = tracks.map((t) => snapshot(t, null, batch))
    setHistory((h) => [...h, ...saved])
    tracks.forEach((t) => e.remove(t.id))
    setTracks([])
    setActiveIds(new Set())
    setSoloIds(new Set())
    setVolumes({})
    setPendingId(null)
    setSeeking(null)
  }

  // Restaure la dernière suppression (une piste, ou toute la sélection) avec ses
  // réglages, et retire les points qu'elle avait rapportés. S'il n'y a pas assez
  // de places libres, on remet ce qui rentre et le reste reste annulable.
  function undoRemoval() {
    const last = history[history.length - 1]
    const free = MAX_TRACKS - tracks.length
    if (!last || free <= 0) return

    playSfx('undo')
    const toRestore = history.filter((r) => r.batch === last.batch).slice(0, free)
    const used = new Set(tracks.map((t) => t.slot))
    const restoredTracks: Track[] = []
    const lostPoints: Record<string, number> = {}

    for (const r of toRestore) {
      // Si un autre fichier a pris son numéro entre-temps, on prend le premier libre
      const slot = used.has(r.track.slot)
        ? Array.from({ length: MAX_TRACKS }, (_, i) => i + 1).find((n) => !used.has(n))!
        : r.track.slot
      used.add(slot)
      const restored = { ...r.track, slot }
      e.setVolume(restored.id, r.volume)
      e.seek(restored, r.startOffset)
      if (r.wasSolo) e.toggleSolo(restored.id)
      restoredTracks.push(restored)
      if (r.team) lostPoints[r.team] = (lostPoints[r.team] ?? 0) + 1
    }

    const all = [...tracks, ...restoredTracks].sort((a, b) => a.slot - b.slot)
    setTracks(all)
    setSoloIds(new Set(all.filter((t) => e.isSolo(t.id)).map((t) => t.id)))
    setVolumes((prev) => ({
      ...prev,
      ...Object.fromEntries(toRestore.map((r) => [r.track.id, r.volume])),
    }))
    setScores((prev) => {
      const next = { ...prev }
      for (const [team, n] of Object.entries(lostPoints)) next[team] = Math.max(0, prev[team] - n)
      return next
    })
    const restoredIds = new Set(toRestore.map((r) => r.track.id))
    setHistory((h) => h.filter((r) => !restoredIds.has(r.track.id)))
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

  // Bouton de lecture unique :
  //  - rien ne joue → lance toutes les pistes
  //  - ça joue → pause (tout se fige)
  //  - en pause → reprend exactement où on s'était arrêté
  const anyActive = activeIds.size > 0
  const transportLabel = paused ? 'Reprendre' : anyActive ? 'Pause' : 'Tout lancer'

  async function onTransport() {
    if (paused || anyActive) await togglePause()
    else await activate(tracks)
  }

  const masterLevel = e.getMasterLevel()
  const limiterReduction = e.getLimiterReduction()

  return (
    <main className="screen wide">
      {/* Symbole de pause géant sur tout l'écran (ne bloque pas les clics) */}
      {paused && (
        <div className="pause-overlay" aria-label="Pause">
          <i />
          <i />
        </div>
      )}

      {intro && (
        <div className="intro-overlay" onClick={() => setIntro(false)}>
          <div className="intro-lines" aria-hidden />
          <div className="intro-card">
            <small>Manche</small>
            <strong>{roundNumber}</strong>
            <span>{round.name}</span>
          </div>
        </div>
      )}
      {outro && (
        <div className="intro-overlay outro" onClick={() => setOutro(false)}>
          <div className="intro-card">
            <strong className="small">Manche terminée !</strong>
          </div>
        </div>
      )}
      {victory && (
        <Victory teams={teams} scores={scores} onClose={() => setVictory(false)} />
      )}

      <h1 className="logo small">Multi Blindtest</h1>

      <div className="layout">
        {/* Barre latérale : toutes les commandes de la partie, toujours visibles */}
        <aside className="sidebar">
          <div className="side-title">Lecture</div>
          <button
            className={`btn btn-xl ${
              paused ? 'btn-pink on' : anyActive ? 'btn-pink' : 'btn-green btn-fill'
            }`}
            onClick={onTransport}
            disabled={tracks.length === 0}
          >
            {transportLabel}
          </button>

          <div className="side-title">Pistes</div>
          <button className="btn" onClick={resetAll} disabled={tracks.length === 0}>
            Reset (retour à 20 s)
          </button>
          <button
            className="btn btn-yellow"
            onClick={toggleRevealAll}
            disabled={tracks.length === 0}
          >
            {allRevealed ? 'Cacher les titres' : 'Voir les titres'}
          </button>
          <button className="btn" onClick={clearSolos} disabled={soloIds.size === 0}>
            Solos off
          </button>
          <button
            className="btn btn-red"
            onClick={undoRemoval}
            disabled={history.length === 0 || tracks.length >= MAX_TRACKS}
            title={
              tracks.length >= MAX_TRACKS
                ? `Déjà ${MAX_TRACKS} pistes : supprime-en une avant d'annuler`
                : 'Remet la dernière piste supprimée et retire son point'
            }
          >
            Annuler suppression
          </button>
          <button
            className="btn btn-red"
            onClick={removeAll}
            disabled={tracks.length === 0}
            title="Retire toutes les pistes, sans point. Récupérable avec « Annuler suppression »."
          >
            Supprimer toute la sélection
          </button>

          <button className="btn btn-yellow btn-fill" onClick={openVictory}>
            🏆 Fin de partie
          </button>
          <button className="btn btn-mini" onClick={toggleMute}>
            {muted ? '🔇 Sons coupés' : '🔊 Sons activés'}
          </button>

          <div className="side-title">Manche</div>
          <div className="round-label">
            <strong>{round.name}</strong>
            <small>
              {roundNumber} / {roundCount}
            </small>
          </div>
          <div className="round-nav">
            <button
              className="btn btn-mini"
              onClick={() => onGoRound(-1)}
              disabled={roundNumber <= 1}
            >
              ◀ Préc.
            </button>
            <button
              className="btn btn-mini"
              onClick={() => onGoRound(1)}
              disabled={roundNumber >= roundCount}
            >
              Suiv. ▶
            </button>
          </div>
          <button className="btn btn-yellow" onClick={onPrep}>
            Préparation
          </button>
          <span className="slots">
            {Array.from({ length: MAX_TRACKS }, (_, i) => (
              <i key={i} className={i < tracks.length ? 'full' : ''} />
            ))}
            <span>
              {tracks.length}/{round.entries.length}
            </span>
          </span>
        </aside>

        <div className="content">
          {/* Scores : les équipes gardent toujours leur place (A, B, C…) */}
          <section className="scores">
            {(() => {
              const best = Math.max(...teams.map((t) => scores[t]))
              return teams.map((team) => {
                const leading = scores[team] === best && best > 0
                return (
                  <div
                    key={team}
                    data-team={team}
                    className={`team ${leading ? 'leading' : ''}`}
                  >
                    <div className="team-name">
                      {leading && '★ '}Team {team}
                    </div>
                    <div className="team-row">
                      <button
                        className="btn btn-mini"
                        onClick={() => adjustScore(team, -1)}
                        title="Retirer 1 point"
                      >
                        −
                      </button>
                      <span className="team-score">{scores[team]}</span>
                      <button
                        className="btn btn-mini"
                        onClick={() => adjustScore(team, 1)}
                        title="Ajouter 1 point"
                      >
                        +
                      </button>
                    </div>
                  </div>
                )
              })
            })()}
          </section>

          {missing.length > 0 && (
            <p className="notice">
              {missing.length} fichier(s) introuvable(s) ou illisible(s) : {missing.join(', ')}. Retourne
              en préparation pour les réimporter.
            </p>
          )}

          {/* Sortie générale : ce qui sort vraiment des haut-parleurs, après le limiteur */}
          <section className="panel master">
            <div className="meter-row">
              <span className="tag">Master</span>
              <LevelMeter level={masterLevel} active />
              <span
                className={`db ${limiterReduction < -0.5 ? 'warn' : ''}`}
                title="Le limiteur écrase les pics pour éviter la saturation quand plusieurs pistes se cumulent"
              >
                {limiterReduction < -0.5
                  ? `Limiteur ${limiterReduction.toFixed(1)} dB`
                  : `${masterLevel.rmsDb.toFixed(1)} dB`}
              </span>
            </div>
          </section>

          <ul className={`tracks ${paused ? 'is-paused' : ''}`}>
            {tracks.length === 0 && (
              <li className="empty">
                {loading ? (
                  <>
                    Chargement des pistes… {loading.done}/{loading.total}
                  </>
                ) : (
                  <>
                    {round.entries.length === 0
                      ? 'Cette manche est vide : ajoute des morceaux dans la préparation.'
                      : 'Plus aucune piste dans cette manche.'}
                    <div className="empty-actions">
                      {hasNext && (
                        <button className="btn btn-green btn-fill" onClick={() => onGoRound(1)}>
                          Manche suivante ▶
                        </button>
                      )}
                      <button className="btn btn-yellow" onClick={onPrep}>
                        Préparation
                      </button>
                    </div>
                  </>
                )}
              </li>
            )}
            {tracks.map((t) => {
              const active = activeIds.has(t.id)
              const position = seeking?.id === t.id ? seeking.value : e.getPosition(t)
              const duration = t.buffer.duration
              const level = e.getLevel(t.id)
              const revealed = revealedIds.has(t.id)

              // Piste en cours de suppression : on remplace la carte par le choix de l'équipe
              if (pendingId === t.id) {
                return (
                  <li key={t.id} className="track pending">
                    <div className="pending-title">★ {t.name} ★ Qui l'a trouvée ?</div>
                    {teams.map((team) => (
                      <button
                        key={team}
                        className="pill"
                        data-team={team}
                        onClick={() => finishRemoval(t, team)}
                      >
                        {team}
                      </button>
                    ))}
                    <button className="btn btn-mini" onClick={() => finishRemoval(t, null)}>
                      Sans point
                    </button>
                    <button className="btn btn-mini btn-red" onClick={() => setPendingId(null)}>
                      Annuler
                    </button>
                  </li>
                )
              }

              return (
                <li key={t.id} className={`track ${active ? 'is-active' : ''}`}>
                  <div className="track-head">
                    <button
                      className={`btn btn-fill btn-play ${active ? 'btn-pink' : 'btn-green'}`}
                      onClick={() => toggleTrack(t)}
                    >
                      {active ? 'Stop' : 'Play'}
                    </button>
                    <span className={`track-name ${revealed ? 'revealed' : ''}`}>
                      {revealed ? t.name : `Piste ${t.slot}`}
                    </span>
                    <button
                      className="btn btn-mini btn-yellow"
                      onClick={() => toggleReveal(t.id)}
                      title={revealed ? 'Masquer le titre' : 'Révéler le titre'}
                    >
                      {revealed ? 'Cacher' : 'Voir'}
                    </button>
                    <button
                      className={`btn btn-mini btn-yellow ${soloIds.has(t.id) ? 'on' : ''}`}
                      onClick={() => toggleSolo(t)}
                      title="Solo : n'écouter que les pistes en solo"
                    >
                      Solo
                    </button>
                    <label className="vol-wrap">
                      <span className="tag-sm">Vol</span>
                      <input
                        className="vol"
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={volumes[t.id] ?? 1}
                        onChange={(ev) => changeVolume(t.id, Number(ev.target.value))}
                        title="Volume"
                      />
                    </label>
                    <button
                      className="btn btn-mini btn-red"
                      onClick={() => askWinner(t)}
                      title="Piste trouvée : choisir l'équipe puis retirer la piste"
                    >
                      ✓ Trouvée
                    </button>
                    <button
                      className="btn btn-mini btn-red btn-x"
                      onClick={() => finishRemoval(t, null)}
                      title="Supprimer cette piste sans point (récupérable avec « Annuler suppression »)"
                      aria-label="Supprimer la piste"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="track-meters">
                    <div className="row">
                      <span className="tag">Position</span>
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
                        style={{ opacity: active ? 1 : 0.5 }}
                      />
                      <span className="time">
                        {formatTime(position)} / {formatTime(duration)}
                      </span>
                    </div>
                    <div className="row">
                      <span className="tag">Niveau</span>
                      <LevelMeter level={level} active={active} />
                      <span className="time">
                        {active ? `${level.rmsDb.toFixed(1)} dB` : '— dB'}
                      </span>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </main>
  )
}
