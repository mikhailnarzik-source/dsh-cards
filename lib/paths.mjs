/**
 * Границы безопасности действий карточек.
 *
 * Раньше корни были прописаны абсолютными путями конкретной Windows-машины:
 * на другой машине и на macOS все действия отвечали «путь вне …», а личные
 * каталоги попадали в исходники. Теперь корни вычисляются на месте:
 *
 * - рабочие папки — реестр рабочих пространств DSH (`workspaceRegistry`),
 *   переменная `DSH_WORKSPACES` (разделитель `;` на Windows и `:` на POSIX)
 *   и текущий каталог как последний запасной вариант;
 * - каталоги просмотра — рабочие папки, `DSH_HOME` (или `~/.dsh`) и личные
 *   `Documents`, `Desktop`, `Downloads` от `homedir()`.
 *
 * Сравнение путей: `resolve` + `realpath` существующей части, на Windows без
 * учёта регистра, на macOS/POSIX регистр значим, имена приводятся к NFC.
 * Обход `..` и выход по симлинкам запрещены. Все функции принимают
 * `platform`/`pathApi`/`realpath` для тестов: поведение darwin проверяется
 * на Windows через `path.posix`.
 */
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const WIN = 'win32'
/** Разделитель нескольких путей в `DSH_WORKSPACES` по платформе. */
const PATH_LIST_SEPARATOR = { win32: ';', default: ':' }
/** Личные папки пользователя, которые можно открыть (только просмотр). */
const PERSONAL_FOLDERS = ['Documents', 'Desktop', 'Downloads']

function defaultRealpath(value) {
  return realpathSync.native(value)
}

function safeRealpath(value, realpath) {
  try {
    return realpath(value)
  } catch {
    return undefined
  }
}

/**
 * Сравнимый вид пути: NFC всегда, нижний регистр только на Windows.
 * @param {string} value путь
 * @param {string} platform `process.platform`
 */
export function compareKey(value, platform = process.platform) {
  const key = String(value).normalize('NFC')
  return platform === WIN ? key.toLowerCase() : key
}

/**
 * Абсолютный путь с раскрытой существующей частью: `realpath` для файла или
 * ближайшего существующего родителя, остаток приставляется как есть. Так
 * проверка границ видит, куда ведёт симлинк, даже если конечный файл ещё
 * не создан.
 */
export function canonicalPath(value, options = {}) {
  const { pathApi = path, realpath = defaultRealpath } = options
  const absolute = pathApi.resolve(String(value))
  const direct = safeRealpath(absolute, realpath)
  if (typeof direct === 'string') return direct
  const missing = []
  let current = absolute
  while (true) {
    const parent = pathApi.dirname(current)
    missing.unshift(pathApi.basename(current))
    if (parent === current) return absolute
    const realParent = safeRealpath(parent, realpath)
    if (typeof realParent === 'string') return pathApi.join(realParent, ...missing)
    current = parent
  }
}

/** Лежит ли `target` внутри `root` (или равен ему) после раскрытия путей. */
export function isInside(root, target, options = {}) {
  const { platform = process.platform, pathApi = path } = options
  const base = canonicalPath(root, options)
  const absolute = canonicalPath(target, options)
  const relative = pathApi.relative(compareKey(base, platform), compareKey(absolute, platform))
  if (relative === '') return true
  return relative !== '..' && !relative.startsWith('..' + pathApi.sep) && !pathApi.isAbsolute(relative)
}

/**
 * Проверить путь карточки против белого списка корней.
 * @returns {{ ok: true, path: string, root: string }
 *   | { ok: false, code: 'empty'|'invalid'|'dotdot'|'no-roots'|'outside', target: string }}
 */
export function resolveInRoots(target, roots, options = {}) {
  const { platform = process.platform, pathApi = path } = options
  if (typeof target !== 'string' || target.trim() === '') {
    return { ok: false, code: 'empty', target: '' }
  }
  const value = target.trim()
  const shown = typeof target === 'string' ? target : ''
  if (value.includes('\u0000')) return { ok: false, code: 'invalid', target: shown }
  const separator = platform === WIN ? /[\\/]+/ : /\//
  if (value.split(separator).includes('..')) return { ok: false, code: 'dotdot', target: value }
  const list = (Array.isArray(roots) ? roots : []).filter((root) => typeof root === 'string' && root.trim() !== '')
  if (list.length === 0) return { ok: false, code: 'no-roots', target: value }
  const absolute = pathApi.resolve(value)
  for (const root of list) {
    if (isInside(root, absolute, options)) {
      return { ok: true, path: absolute, root: pathApi.resolve(root.trim()) }
    }
  }
  return { ok: false, code: 'outside', target: value }
}

/**
 * Корни безопасности для текущей машины.
 *
 * `registry` — пути из реестра рабочих пространств DSH; если он пуст,
 * используются `DSH_WORKSPACES` и только потом текущий каталог.
 * @returns {{ workspaces: string[], open: string[] }}
 */
export function securityRoots(options = {}) {
  const {
    registry = [],
    env = process.env,
    cwd = process.cwd(),
    home = homedir(),
    platform = process.platform,
    pathApi = path,
  } = options
  const pathOptions = { ...options, platform, pathApi }
  const separator = platform === WIN ? PATH_LIST_SEPARATOR.win32 : PATH_LIST_SEPARATOR.default

  const push = (list, value) => {
    if (typeof value === 'string' && value.trim() !== '') list.push(pathApi.resolve(value.trim()))
  }
  const dedupe = (list) => {
    const seen = new Set()
    const unique = []
    for (const item of list) {
      const key = compareKey(canonicalPath(item, pathOptions), platform)
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(item)
    }
    return unique
  }

  const workspaces = []
  for (const item of Array.isArray(registry) ? registry : []) {
    push(workspaces, typeof item === 'string' ? item : item?.path)
  }
  const explicit = typeof env.DSH_WORKSPACES === 'string' ? env.DSH_WORKSPACES : ''
  for (const part of explicit.split(separator)) push(workspaces, part)
  if (workspaces.length === 0) push(workspaces, cwd)

  const homeDir = typeof home === 'string' && home.trim() !== '' ? pathApi.resolve(home.trim()) : ''
  const dshHome = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== ''
    ? pathApi.resolve(env.DSH_HOME.trim())
    : (homeDir === '' ? '' : pathApi.join(homeDir, '.dsh'))

  const open = [...workspaces]
  push(open, dshHome)
  for (const folder of PERSONAL_FOLDERS) {
    if (homeDir !== '') push(open, pathApi.join(homeDir, folder))
  }
  return { workspaces: dedupe(workspaces), open: dedupe(open) }
}
