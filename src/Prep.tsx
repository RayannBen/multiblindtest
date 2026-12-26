import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { MAX_TRACKS } from './audioEngine'
import {
  compareNames,
  displayName,
  mergeFiles,
  newRound,
  shuffle,
  type LibraryItem,
  type Round,
} from './library'

type Filter = 'all' | 'free' | 'used' | 'missing'

type PrepProps = {
  library: LibraryItem[]
  setLibrary: Dispatch<SetStateAction<LibraryItem[]>>
  rounds: Round[]
  setRounds: Dispatch<SetStateAction<Round[]>>
  activeRoundId: string | null
  setActiveRoundId: (id: string) => void
  onPlay: (roundId: string) => void
  onStart: () => void
  onNewGame: () => void
}

// Sans accents ni majuscules, pour une recherche tolérante
const normalize = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

const FILE_ACCEPT = 'audio/*,.mp3,.m4a,.wav,.ogg,.flac,.aac'

// Attribut non standard (mais supporté partout) qui permet de choisir un dossier entier
const folderAttrs = { webkitdirectory: '', directory: '' } as Record<string, string>

// Écran de préparation : on importe les morceaux dans la bibliothèque, puis on compose les manches.
export function Prep({
  library,
  setLibrary,
  rounds,
  setRounds,
  activeRoundId,
  setActiveRoundId,
  onPlay,
  onStart,
  onNewGame,
}: PrepProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [message, setMessage] = useState('')
  const [genRounds, setGenRounds] = useState(5)
  const [genSize, setGenSize] = useState(4)
  // Historique des suppressions (manches, morceaux d'une manche) pour « Annuler suppression »
  const [history, setHistory] = useState<{ rounds: Round[]; activeRoundId: string | null }[]>([])

  function snapshot() {
    setHistory((h) => [...h, { rounds, activeRoundId }])
  }

  function undoDeletion() {
    const last = history[history.length - 1]
    if (!last) return
    setHistory((h) => h.slice(0, -1))
    setRounds(last.rounds)
    if (last.activeRoundId) setActiveRoundId(last.activeRoundId)
  }

  const byId = useMemo(() => new Map(library.map((it) => [it.id, it])), [library])

  // Pour chaque morceau : dans quelles manches (numéros) il figure
  const usage = useMemo(() => {
    const map = new Map<string, number[]>()
    rounds.forEach((r, i) => {
      for (const en of r.entries) map.set(en.libId, [...(map.get(en.libId) ?? []), i + 1])
    })
    return map
  }, [rounds])

  const stats = useMemo(() => {
    let used = 0
    let missing = 0
    for (const it of library) {
      if (usage.has(it.id)) used++
      if (!it.file) missing++
    }
    return { total: library.length, used, free: library.length - used, missing }
  }, [library, usage])

  const visible = useMemo(() => {
    const q = normalize(query.trim())
    return library
      .filter((it) => {
        if (q && !normalize(it.fileName).includes(q)) return false
        if (filter === 'free') return !usage.has(it.id)
        if (filter === 'used') return usage.has(it.id)
        if (filter === 'missing') return !it.file
        return true
      })
      .sort((a, b) => compareNames(displayName(a.fileName), displayName(b.fileName)))
  }, [library, query, filter, usage])

  const activeRound = rounds.find((r) => r.id === activeRoundId) ?? rounds[0]
  const canStart = rounds.some(
    (r) => r.entries.length > 0 && r.entries.every((en) => byId.get(en.libId)?.file),
  )
  const activeNumber = activeRound ? rounds.indexOf(activeRound) + 1 : 0

  // ---------- Import ----------

  function importFiles(files: File[]) {
    if (files.length === 0) return
    const r = mergeFiles(library, files)
    setLibrary(r.library)
    const parts = [`${r.added} ajouté(s)`]
    if (r.relinked > 0) parts.push(`${r.relinked} rattaché(s) à la bibliothèque`)
    if (r.duplicates > 0) parts.push(`${r.duplicates} déjà présent(s)`)
    if (r.ignored > 0) parts.push(`${r.ignored} fichier(s) non audio ignoré(s)`)
    setMessage(parts.join(' · '))
  }

  // ---------- Sélection ----------

  const allVisibleSelected = visible.length > 0 && visible.every((it) => selected.has(it.id))

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectVisible() {
    setSelected(allVisibleSelected ? new Set() : new Set(visible.map((it) => it.id)))
  }

  // ---------- Manches ----------

  function patchRound(id: string, change: (r: Round) => Round) {
    setRounds((prev) => prev.map((r) => (r.id === id ? change(r) : r)))
  }

  function addRound() {
    // Pas de manche vide en double : on réutilise celle qui est déjà vide
    const empty = rounds.find((r) => r.entries.length === 0)
    if (empty) {
      setActiveRoundId(empty.id)
      return
    }
    const round = newRound(rounds.length + 1)
    setRounds((prev) => [...prev, round])
    setActiveRoundId(round.id)
  }

  function deleteRound(round: Round) {
    snapshot()
    const remaining = rounds.filter((r) => r.id !== round.id)
    setRounds(remaining)
    if (activeRoundId === round.id && remaining.length > 0) setActiveRoundId(remaining[0].id)
  }

  function addToRound(round: Round, ids: string[]) {
    const present = new Set(round.entries.map((en) => en.libId))
    const free = MAX_TRACKS - round.entries.length
    if (free <= 0) {
      setMessage(`« ${round.name} » est pleine (${MAX_TRACKS} morceaux maximum).`)
      return
    }
    const picked = ids.filter((id) => !present.has(id)).slice(0, free)
    const skipped = ids.filter((id) => !present.has(id)).length - picked.length

    // Morceaux déjà utilisés dans une autre manche : on demande avant de les remettre

    if (picked.length > 0) {
      patchRound(round.id, (r) => ({
        ...r,
        entries: [...r.entries, ...picked.map((libId) => ({ libId }))],
      }))
    }
    setSelected(new Set())
    setMessage(
      skipped > 0
        ? `${picked.length} ajouté(s) à « ${round.name} » — ${skipped} non ajouté(s) : la manche est limitée à ${MAX_TRACKS}.`
        : picked.length > 0
          ? `${picked.length} ajouté(s) à « ${round.name} ».`
          : '',
    )
  }

  function moveEntry(round: Round, index: number, delta: -1 | 1) {
    const target = index + delta
    if (target < 0 || target >= round.entries.length) return
    patchRound(round.id, (r) => {
      const entries = [...r.entries]
      ;[entries[index], entries[target]] = [entries[target], entries[index]]
      return { ...r, entries }
    })
  }

  // Morceaux disponibles pour un tirage : fichier présent et pas déjà dans une manche
  function freePool() {
    return shuffle(library.filter((it) => it.file && !usage.has(it.id)))
  }

  function fillRandom(round: Round) {
    const free = MAX_TRACKS - round.entries.length
    const picked = freePool().slice(0, free)
    if (picked.length === 0) {
      setMessage('Aucun morceau libre à tirer.')
      return
    }
    patchRound(round.id, (r) => ({
      ...r,
      entries: [...r.entries, ...picked.map((it) => ({ libId: it.id }))],
    }))
    setMessage(`${picked.length} morceau(x) tiré(s) au hasard dans « ${round.name} ».`)
  }

  function generateRounds() {
    const size = Math.max(1, Math.min(MAX_TRACKS, genSize))
    const pool = freePool()
    const created: Round[] = []
    // Les manches vides existantes sont écartées : le tirage ne laisse jamais de manche vide
    const kept = rounds.filter((r) => r.entries.length > 0)
    for (let i = 0; i < genRounds && pool.length > 0; i++) {
      const round = newRound(kept.length + created.length + 1)
      round.entries = pool.splice(0, size).map((it) => ({ libId: it.id }))
      created.push(round)
    }
    if (created.length === 0) {
      setMessage('Aucun morceau libre : tout est déjà dans une manche.')
      return
    }
    setRounds([...kept, ...created])
    setActiveRoundId(created[0].id)
    const total = created.reduce((n, r) => n + r.entries.length, 0)
    setMessage(`${created.length} manche(s) créée(s) avec ${total} morceaux libres.`)
  }

  // ---------- Affichage ----------

  return (
    <main className="screen wide prep">
      <header className="prep-head">
        <h1 className="logo small">Préparation</h1>
        <div className="prep-stats">
          <span>
            <b>{stats.total}</b> morceaux
          </span>
          <span>
            <b>{stats.free}</b> libres
          </span>
          <span>
            <b>{stats.used}</b> dans une manche
          </span>
          {stats.missing > 0 && (
            <span className="stat-warn">
              <b>{stats.missing}</b> à recharger
            </span>
          )}
        </div>
        <button className="btn btn-mini btn-red" onClick={onNewGame}>
          Nouvelle partie
        </button>
      </header>

      {stats.missing > 0 && (
        <p className="notice">
          {stats.missing} morceau(x) sont à recharger (la page a été rechargée). Réimporte ton dossier
          de musique : ils seront reconnus automatiquement et tes manches sont conservées.
        </p>
      )}
      {message && <p className="prep-message">{message}</p>}

      <div className="prep-grid">
        {/* ---------- Bibliothèque ---------- */}
        <section className="panel lib-panel">
          <h2 className="panel-title">Bibliothèque</h2>

          <div className="lib-import">
            <label className="btn btn-green btn-fill file-btn">
              + Importer des fichiers
              <input
                className="sr-only"
                type="file"
                accept={FILE_ACCEPT}
                multiple
                onChange={(ev) => {
                  // On copie la liste avant de vider le champ, pour pouvoir réimporter les mêmes fichiers
                  const files = Array.from(ev.target.files ?? [])
                  ev.target.value = ''
                  importFiles(files)
                }}
              />
            </label>
            <label className="btn file-btn">
              + Importer un dossier
              <input
                className="sr-only"
                type="file"
                multiple
                {...folderAttrs}
                onChange={(ev) => {
                  const files = Array.from(ev.target.files ?? [])
                  ev.target.value = ''
                  importFiles(files)
                }}
              />
            </label>
          </div>

          <div className="lib-tools">
            <input
              className="lib-search"
              type="search"
              placeholder="Rechercher un titre ou un artiste…"
              value={query}
              onChange={(ev) => setQuery(ev.target.value)}
            />
            <div className="chips">
              {(
                [
                  ['all', `Tous (${stats.total})`],
                  ['free', `Libres (${stats.free})`],
                  ['used', `Utilisés (${stats.used})`],
                  ...(stats.missing > 0 ? [['missing', `À recharger (${stats.missing})`]] : []),
                ] as [Filter, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  className={`chip ${filter === value ? 'on' : ''}`}
                  onClick={() => setFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="lib-head">
            <label className="check-all">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={toggleSelectVisible}
                disabled={visible.length === 0}
              />
              <span>
                {selected.size > 0
                  ? `${selected.size} sélectionné(s)`
                  : `Tout sélectionner (${visible.length})`}
              </span>
            </label>
            <button
              className="btn btn-mini btn-green btn-fill"
              disabled={selected.size === 0 || !activeRound}
              onClick={() => activeRound && addToRound(activeRound, [...selected])}
              title="Les morceaux sont ajoutés dans l'ordre, jusqu'à 6 par manche"
            >
              Ajouter à « {activeRound?.name ?? '—'} »
            </button>
          </div>

          <ul className="lib-list">
            {library.length === 0 && (
              <li className="empty">
                Importe tes morceaux (des centaines d'un coup, ou un dossier entier) : ils ne sont
                lus que lorsque leur manche est jouée.
              </li>
            )}
            {library.length > 0 && visible.length === 0 && (
              <li className="empty">Aucun morceau ne correspond.</li>
            )}
            {visible.map((it) => {
              const inRounds = usage.get(it.id) ?? []
              const inActive = !!activeRound?.entries.some((en) => en.libId === it.id)
              return (
                <li key={it.id} className={`lib-row ${selected.has(it.id) ? 'is-selected' : ''}`}>
                  <input
                    type="checkbox"
                    checked={selected.has(it.id)}
                    onChange={() => toggleSelect(it.id)}
                    aria-label={`Sélectionner ${displayName(it.fileName)}`}
                  />
                  <span className="lib-name" title={it.fileName}>
                    {displayName(it.fileName)}
                  </span>
                  {!it.file && <span className="badge badge-miss">À recharger</span>}
                  {inRounds.length > 0 ? (
                    <span className="badge badge-used">
                      Manche {inRounds.join(', ')}
                    </span>
                  ) : (
                    <span className="badge badge-free">Libre</span>
                  )}
                  <button
                    className="btn btn-mini"
                    disabled={!activeRound || inActive}
                    onClick={() => activeRound && addToRound(activeRound, [it.id])}
                    title={inActive ? 'Déjà dans cette manche' : `Ajouter à « ${activeRound?.name} »`}
                  >
                    {inActive ? '✓' : '+'}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>

        {/* ---------- Manches ---------- */}
        <section className="panel rounds-panel">
          <h2 className="panel-title">Manches</h2>

          <div className="rounds-tools">
            <button
              className="btn btn-green btn-fill"
              onClick={onStart}
              disabled={!canStart}
              title={canStart ? 'Lancer la première manche' : 'Remplis une manche (fichiers présents) pour commencer'}
            >
              ▶ Start
            </button>
            <button className="btn btn-fill" onClick={addRound}>
              + Nouvelle manche
            </button>
            <button className="btn" onClick={undoDeletion} disabled={history.length === 0}>
              Annuler suppression
            </button>
            <div className="gen-box">
              <span>Tirage au hasard :</span>
              <input
                type="number"
                min={1}
                max={50}
                value={genRounds}
                onChange={(ev) => setGenRounds(Number(ev.target.value) || 1)}
                aria-label="Nombre de manches"
              />
              <span>manches de</span>
              <input
                type="number"
                min={1}
                max={MAX_TRACKS}
                value={genSize}
                onChange={(ev) => setGenSize(Number(ev.target.value) || 1)}
                aria-label="Morceaux par manche"
              />
              <button
                className="btn btn-mini btn-yellow"
                onClick={generateRounds}
                disabled={stats.free === 0}
                title="Répartit au hasard les morceaux libres dans de nouvelles manches"
              >
                Générer
              </button>
            </div>
          </div>

          {rounds.length === 0 && (
            <p className="empty">Aucune manche : crée-en une, ou lance un tirage au hasard.</p>
          )}

          <ul className="rounds">
            {rounds.map((round, ri) => {
              const isActive = round.id === activeRound?.id
              const missingInRound = round.entries.filter((en) => !byId.get(en.libId)?.file).length
              return (
                <li
                  key={round.id}
                  className={`round-card ${isActive ? 'is-active' : ''}`}
                  onClick={() => setActiveRoundId(round.id)}
                >
                  <div className="round-head">
                    <span className="round-num">{ri + 1}</span>
                    <input
                      className="round-name"
                      value={round.name}
                      onChange={(ev) => patchRound(round.id, (r) => ({ ...r, name: ev.target.value }))}
                      onClick={(ev) => ev.stopPropagation()}
                      aria-label="Nom de la manche"
                    />
                    <span className={`round-count ${round.entries.length >= MAX_TRACKS ? 'full' : ''}`}>
                      {round.entries.length}/{MAX_TRACKS}
                    </span>
                  </div>

                  {isActive ? (
                    <>
                      <ol className="entries">
                        {round.entries.length === 0 && (
                          <li className="entry-empty">
                            Vide : sélectionne des morceaux à gauche, puis « Ajouter ».
                          </li>
                        )}
                        {round.entries.map((en, i) => {
                          const item = byId.get(en.libId)
                          return (
                            <li key={en.libId} className="entry-row">
                              <span className="entry-num">{i + 1}</span>
                              <span className="entry-name" title={item?.fileName}>
                                {item ? displayName(item.fileName) : '(morceau supprimé)'}
                              </span>
                              {item && !item.file && <span className="badge badge-miss">À recharger</span>}
                              <button
                                className="btn btn-mini"
                                onClick={() => moveEntry(round, i, -1)}
                                disabled={i === 0}
                                aria-label="Monter"
                              >
                                ↑
                              </button>
                              <button
                                className="btn btn-mini"
                                onClick={() => moveEntry(round, i, 1)}
                                disabled={i === round.entries.length - 1}
                                aria-label="Descendre"
                              >
                                ↓
                              </button>
                              <button
                                className="btn btn-mini btn-red"
                                onClick={() => {
                                  snapshot()
                                  patchRound(round.id, (r) => ({
                                    ...r,
                                    entries: r.entries.filter((x) => x.libId !== en.libId),
                                  }))
                                }}
                                aria-label="Retirer de la manche"
                              >
                                ✕
                              </button>
                            </li>
                          )
                        })}
                      </ol>
                      <div className="round-actions">
                        <button
                          className="btn btn-green btn-fill"
                          disabled={round.entries.length === 0 || missingInRound > 0}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            onPlay(round.id)
                          }}
                          title={
                            missingInRound > 0
                              ? 'Réimporte les fichiers à recharger avant de jouer'
                              : 'Lancer cette manche'
                          }
                        >
                          Jouer cette manche
                        </button>
                        <button
                          className="btn btn-mini btn-yellow"
                          onClick={() => fillRandom(round)}
                          disabled={round.entries.length >= MAX_TRACKS}
                          title="Complète avec des morceaux libres tirés au hasard"
                        >
                          Compléter au hasard
                        </button>
                        <button
                          className="btn btn-mini"
                          onClick={() => {
                            snapshot()
                            patchRound(round.id, (r) => ({ ...r, entries: [] }))
                          }}
                          disabled={round.entries.length === 0}
                        >
                          Vider
                        </button>
                        <button className="btn btn-mini btn-red" onClick={() => deleteRound(round)}>
                          Supprimer
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="round-summary">
                      {round.entries.length === 0
                        ? 'Vide'
                        : round.entries
                            .map((en) => {
                              const item = byId.get(en.libId)
                              return item ? displayName(item.fileName) : '?'
                            })
                            .join(' · ')}
                    </div>
                  )}
                  {isActive && activeNumber > 0 && <span className="sr-only">Manche {activeNumber} active</span>}
                </li>
              )
            })}
          </ul>
        </section>
      </div>
    </main>
  )
}
