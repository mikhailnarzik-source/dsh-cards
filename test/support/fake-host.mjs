/**
 * Общие подмены для тестов платформенного слоя `dsh-cards`.
 *
 * `spawn` подменяется событийной заглушкой: тест задаёт ответ команды, а
 * `recorder` записывает `command/args/options`, чтобы проверить отсутствие
 * оболочки и точные аргументы (пути с пробелами, кириллицей, инъекции).
 */
import { EventEmitter } from 'node:events'
import path from 'node:path'

import { createHostEnv } from '../../lib/platform.mjs'

/** Заглушка ChildProcess: события как у настоящего `spawn`. */
export function fakeChild(options = {}) {
  const {
    stdout = '',
    stderr = '',
    code = 0,
    error = null,
    hang = false,
    emitSpawn = true,
  } = options
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdin = {
    data: '',
    ended: false,
    write(chunk) {
      this.data += String(chunk)
      return true
    },
    end() {
      this.ended = true
    },
  }
  child.pid = 4242
  child.killed = false
  child.unrefed = false
  child.kill = () => { child.killed = true }
  child.unref = () => { child.unrefed = true }
  queueMicrotask(() => {
    if (error !== null) {
      const failure = typeof error === 'string' ? Object.assign(new Error(error), { code: error }) : error
      child.emit('error', failure)
      return
    }
    if (emitSpawn) child.emit('spawn')
    if (hang) return
    if (stdout !== '') child.stdout.emit('data', Buffer.from(String(stdout)))
    if (stderr !== '') child.stderr.emit('data', Buffer.from(String(stderr)))
    child.emit('close', code)
  })
  return child
}

/**
 * Подменённый `spawn`: `handler(command, args, options)` возвращает настройки
 * заглушки. Без обработчика — успешный процесс без вывода.
 */
export function createSpawnRecorder(handler = () => ({})) {
  const calls = []
  const spawn = (command, args, options) => {
    calls.push({ command, args, options })
    const answer = handler(command, args, options) ?? {}
    if (answer.throwError) throw new Error(answer.throwError)
    return fakeChild(answer)
  }
  return { calls, spawn }
}

/**
 * Платформенное окружение для теста: `exists`/`readdir`/`readFile` подменяются
 * простыми наборами, `spawn` пишет вызовы.
 */
export function createTestEnv(platform, options = {}) {
  const root = platform === 'win32'
    ? (options.home ?? 'C:\\Users\\tester')
    : (options.home ?? '/Users/tester')
  const pathApi = options.pathApi ?? (platform === 'win32' ? path.win32 : path.posix)
  /** Windows-пути сравниваются без учёта регистра, как в настоящей ФС. */
  const same = platform === 'win32'
    ? (value) => String(value).toLowerCase()
    : (value) => String(value)
  const files = new Set((options.files ?? []).map(same))
  const listed = new Set((options.executables ?? []).map(same))
  const directories = new Map(Object.entries(options.directories ?? {}))
  const recordedFiles = new Map(Object.entries(options.fileContents ?? {}))
  const copied = []
  const exists = options.exists ?? ((value) => files.has(same(value)) || listed.has(same(value)))
  const readdir = options.readdir ?? ((dir) => directories.get(dir) ?? [])
  const readFile = options.readFile ?? ((file) => {
    if (!recordedFiles.has(file)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return recordedFiles.get(file)
  })
  const copyFile = options.copyFile ?? ((source, target) => { copied.push({ source, target }) })
  const recorder = createSpawnRecorder(options.handler)
  const env = createHostEnv({
    platform,
    env: options.vars ?? {},
    home: options.home ?? root,
    cwd: options.cwd ?? root,
    pathApi,
    spawn: recorder.spawn,
    exists,
    readdir,
    readFile,
    copyFile,
    realpath: options.realpath ?? ((value) => value),
  })
  return { env, ...recorder, files, listed, directories, copied, exists, readdir, readFile }
}

/** Простая запись каталога для `readdir(dir, { withFileTypes: true })`. */
export function dirent(name, kind) {
  return {
    name,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'directory',
  }
}
