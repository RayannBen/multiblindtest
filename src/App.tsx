import { useEffect, useRef, useState } from 'react'
import { AudioEngine } from './audioEngine'
import { Game } from './Game'
import { Prep } from './Prep'
import { loadSaved, newRound, save, type LibraryItem, type Round } from './library'

const ALL_TEAMS = ['A', 'B', 'C', 'D', 'E']

const zeroScores = (teams: string[], from: Record<string, number> = {}) =>
  Object.fromEntries(teams.map((team) => [team, from[team] ?? 0]))

// Écran de départ : choix du nombre d'équipes
function TeamSetup({ onStart }: { onStart: (teamCount: number) => void }) {
  const [count, setCount] = useState(3)
  return (
    <main className="screen setup">
      <h1 className="logo">
        Multi
        <br />
        Blindtest
      </h1>
      <p className="tagline">★ Combien d'équipes ? ★</p>
      <div className="count-row">
        {[2, 3, 4, 5].map((n) => (
          <button
            key={n}
            className={`btn btn-big ${n === count ? 'on' : ''}`}
            onClick={() => setCount(n)}
          >
            {n}
          </button>
        ))}
      </div>
      <button className="btn btn-pink btn-big blink" onClick={() => onStart(count)}>
        Press start
      </button>
    </main>
  )
}

function App() {
  // Sauvegarde du navigateur : lue une seule fois, au démarrage
  const [saved] = useState(loadSaved)

  const [teamCount, setTeamCount] = useState<number | null>(saved?.teamCount ?? null)
  const [scores, setScores] = useState<Record<string, number>>(() =>
    zeroScores(ALL_TEAMS.slice(0, saved?.teamCount ?? 0), saved?.scores),
  )
  // Après un rechargement, on connaît les morceaux mais plus leurs fichiers (file = null)
  const [library, setLibrary] = useState<LibraryItem[]>(
    () => saved?.library.map((it) => ({ ...it, file: null })) ?? [],
  )
  const [rounds, setRounds] = useState<Round[]>(() =>
    saved && saved.rounds.length > 0 ? saved.rounds : [newRound(1)],
  )
  const [activeRoundId, setActiveRoundId] = useState<string | null>(saved?.activeRoundId ?? null)
  const [playingRoundId, setPlayingRoundId] = useState<string | null>(null) // null = préparation

  // Un seul moteur audio pour toute l'appli, conservé d'une manche à l'autre
  const engine = useRef<AudioEngine | null>(null)
  if (!engine.current) engine.current = new AudioEngine()

  // Sauvegarde automatique (sans les fichiers eux-mêmes)
  useEffect(() => {
    save({
      version: 1,
      teamCount,
      scores,
      library: library.map(({ id, fileName, size }) => ({ id, fileName, size })),
      rounds,
      activeRoundId,
    })
  }, [teamCount, scores, library, rounds, activeRoundId])

  function startGame(count: number) {
    setTeamCount(count)
    setScores(zeroScores(ALL_TEAMS.slice(0, count)))
  }

  // Remet les équipes et les scores à zéro, en gardant bibliothèque et manches
  function newGame() {
    if (!window.confirm('Recommencer une partie ? Les scores seront remis à zéro (la bibliothèque et les manches sont conservées).')) {
      return
    }
    setTeamCount(null)
    setScores({})
    setPlayingRoundId(null)
  }

  function goRound(delta: -1 | 1) {
    const index = rounds.findIndex((r) => r.id === playingRoundId)
    // On saute les manches vides
    let i = index + delta
    while (rounds[i] && rounds[i].entries.length === 0) i += delta
    const target = rounds[i]
    if (target) {
      setPlayingRoundId(target.id)
      setActiveRoundId(target.id)
    }
  }

  // Mémorise le point de départ réglé pendant le jeu dans la manche (null = on l'efface)
  function setStartOffset(libId: string, seconds: number | null) {
    setRounds((prev) =>
      prev.map((r) =>
        r.id !== playingRoundId
          ? r
          : {
              ...r,
              entries: r.entries.map((en) =>
                en.libId === libId ? { ...en, startOffset: seconds ?? undefined } : en,
              ),
            },
      ),
    )
  }

  const teams = ALL_TEAMS.slice(0, teamCount ?? 0)
  const playing = rounds.find((r) => r.id === playingRoundId)

  return (
    <>
      {/* Décor synthwave : soleil rayé et grille en perspective */}
      <div className="sun" aria-hidden />
      <div className="grid-floor" aria-hidden />
      {teamCount === null ? (
        <TeamSetup onStart={startGame} />
      ) : playing ? (
        <Game
          key={playing.id}
          engine={engine.current}
          teams={teams}
          scores={scores}
          setScores={setScores}
          round={playing}
          roundNumber={rounds.indexOf(playing) + 1}
          hasNext={rounds.slice(rounds.indexOf(playing) + 1).some((r) => r.entries.length > 0)}
          roundCount={rounds.length}
          library={library}
          onStartOffset={setStartOffset}
          onGoRound={goRound}
          onPrep={() => setPlayingRoundId(null)}
        />
      ) : (
        <Prep
          library={library}
          setLibrary={setLibrary}
          rounds={rounds}
          setRounds={setRounds}
          activeRoundId={activeRoundId}
          setActiveRoundId={setActiveRoundId}
          onPlay={(id) => {
            setActiveRoundId(id)
            setPlayingRoundId(id)
          }}
          onStart={() => {
            const first = rounds.find(
              (r) => r.entries.length > 0 && r.entries.every((en) => library.find((l) => l.id === en.libId)?.file),
            )
            if (first) {
              setActiveRoundId(first.id)
              setPlayingRoundId(first.id)
            }
          }}
          onNewGame={newGame}
        />
      )}
    </>
  )
}

export default App
