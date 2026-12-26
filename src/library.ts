// Bibliothèque de morceaux et manches.
//
// Principe pour tenir des centaines de morceaux sans saturer la mémoire :
// la bibliothèque ne garde que des références aux fichiers (File) et leur nom.
// Un fichier n'est lu et décodé que lorsque sa manche est jouée.

export type LibraryItem = {
  id: string
  fileName: string // par exemple « Daft Punk - One More Time.mp3 »
  size: number // octets : avec le nom, sert à reconnaître le même fichier à la réimportation
  file: File | null // null = à recharger (la page a été rechargée, le navigateur a oublié le fichier)
}

export type RoundEntry = {
  libId: string
  startOffset?: number // point de départ réglé pour ce morceau, en secondes
}

export type Round = {
  id: string
  name: string
  entries: RoundEntry[]
}

export function newRound(number: number): Round {
  return { id: crypto.randomUUID(), name: `Manche ${number}`, entries: [] }
}

// ---------- Fichiers ----------

const AUDIO_EXT = /\.(mp3|m4a|wav|ogg|flac|aac)$/i

export function isAudioFile(f: File) {
  return f.type.startsWith('audio/') || AUDIO_EXT.test(f.name)
}

// Nom affiché : le nom du fichier sans l'extension
export function displayName(fileName: string) {
  return fileName.replace(AUDIO_EXT, '')
}

const keyOf = (fileName: string, size: number) => `${fileName}\u0000${size}`

export type MergeResult = {
  library: LibraryItem[]
  added: number // nouveaux morceaux
  relinked: number // morceaux déjà connus dont le fichier a été rattaché
  duplicates: number // déjà présents, ignorés
  ignored: number // pas de l'audio
}

// Ajoute des fichiers à la bibliothèque. Un fichier déjà connu (même nom, même taille)
// n'est pas dupliqué : on lui rattache simplement son fichier s'il l'avait perdu.
// Ne lit jamais le contenu des fichiers, donc c'est instantané même avec des centaines.
export function mergeFiles(library: LibraryItem[], files: File[]): MergeResult {
  const byKey = new Map(library.map((it) => [keyOf(it.fileName, it.size), it]))
  const next = [...library]
  let added = 0
  let relinked = 0
  let duplicates = 0
  let ignored = 0

  for (const file of files) {
    if (!isAudioFile(file)) {
      ignored++
      continue
    }
    const key = keyOf(file.name, file.size)
    const known = byKey.get(key)
    if (known) {
      if (known.file === null) {
        // On remplace l'élément par une copie (on ne modifie jamais l'ancien état)
        const updated = { ...known, file }
        next[next.indexOf(known)] = updated
        byKey.set(key, updated)
        relinked++
      } else {
        duplicates++
      }
      continue
    }
    const item: LibraryItem = { id: crypto.randomUUID(), fileName: file.name, size: file.size, file }
    byKey.set(key, item)
    next.push(item)
    added++
  }

  return { library: next, added, relinked, duplicates, ignored }
}

// Tri naturel : « Titre 2 » avant « Titre 10 », sans tenir compte des accents ni de la casse
export function compareNames(a: string, b: string) {
  return a.localeCompare(b, 'fr', { numeric: true, sensitivity: 'base' })
}

// Mélange (Fisher-Yates)
export function shuffle<T>(list: T[]): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

// ---------- Sauvegarde dans le navigateur ----------
//
// On sauvegarde la liste des morceaux (nom + taille), les manches et les scores,
// mais pas les fichiers eux-mêmes. Après un rechargement, les morceaux apparaissent
// « à recharger » : il suffit de réimporter le dossier pour les rattacher.

export type SavedState = {
  version: 1
  teamCount: number | null
  scores: Record<string, number>
  library: { id: string; fileName: string; size: number }[]
  rounds: Round[]
  activeRoundId: string | null
}

const STORAGE_KEY = 'multiblindtest.v1'

export function loadSaved(): SavedState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as SavedState
    return data.version === 1 ? data : null
  } catch {
    return null // sauvegarde illisible : on repart de zéro
  }
}

export function save(state: SavedState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // stockage plein ou interdit : tant pis, le jeu fonctionne quand même
  }
}
