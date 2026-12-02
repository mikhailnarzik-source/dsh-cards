/**
 * Платформенный слой команд `dsh-cards`.
 *
 * Действия карточек были Windows-only: `cmd /c start`, `explorer.exe`,
 * PowerShell-диалоги, `apps.ps1`. Здесь каждая команда собирается под
 * платформу, а запускается через `spawn` с массивом аргументов и
 * `shell: false` — оболочка не участвует, поэтому путь или ссылка с `&`,
 * кавычкой или `$(...)` остаётся обычным аргументом (инъекций нет).
 * Windows-ветки сохранены по смыслу: Explorer/`start`-семейство, PowerShell
 * только для Windows-специфичных задач (иконки, реестр, диалоги, `apps.ps1`).
 *
 * Всё окружение (платформа, переменные, spawn, fs, homedir) передаётся
 * объектом `env`, который создаёт `createHostEnv`. Поэтому darwin/linux
 * проверяются на Windows: тесты подменяют `spawn`, `exists`, `readFile`.
 */
import { spawn as nodeSpawn } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WIN = 'win32'
const DARWIN = 'darwin'
const LINUX = 'linux'

/** Путь к `apps.ps1` рядом с пакетом: нужен только на Windows. */
const APPS_SCRIPT = fileURLToPath(new URL('../apps.ps1', import.meta.url))

/** Каталоги, которые GUI-приложение на macOS/Linux не всегда видит в PATH. */
const STANDARD_DIRS = {
  darwin: ['/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin', '/usr/bin', '/bin'],
  linux: ['/usr/local/bin', '/usr/bin', '/bin', '/snap/bin'],
}

/** Дружелюбные имена программ по имени exe (Windows-ассоциации). */
const APP_NAMES = {
  notepad: 'Блокнот',
  code: 'Visual Studio Code',
  explorer: 'Проводник',
  acrobat: 'Adobe Acrobat',
  acrord32: 'Adobe Acrobat',
  sublime_text: 'Sublime Text',
  notepadpp: 'Notepad++',
  mspaint: 'Paint',
  winword: 'Word',
  powerpnt: 'PowerPoint',
  msword: 'Word',
  vlc: 'VLC media player',
  cmd: 'Командная строка',
}

/**
 * Создать платформенное окружение. Все поля можно подменить в тестах.
 * @param {object} [options]
 * @param {string} [options.platform] `process.platform`-совместимая строка
 * @param {NodeJS.ProcessEnv} [options.env] переменные окружения
 * @param {string} [options.home] домашний каталог
 * @param {string} [options.cwd] текущий каталог для относительных путей
 * @param {object} [options.pathApi] `path.win32` или `path.posix`
 * @param {Function} [options.spawn] `child_process.spawn`
 * @param {Function} [options.exists] проверка существования
 * @param {Function} [options.readdir] чтение каталога
 * @param {Function} [options.readFile] чтение файла
 * @param {Function} [options.copyFile] копирование файла
 */
export function createHostEnv(options = {}) {
  const platform = typeof options.platform === 'string' ? options.platform : process.platform
  const env = options.env ?? process.env
  const fallbackHome = platform === WIN
    ? (env.USERPROFILE ?? env.HOMEDRIVE ?? homedir())
    : (env.HOME ?? homedir())
  const home = typeof options.home === 'string' && options.home !== '' ? options.home : fallbackHome
  const pathApi = options.pathApi ?? (platform === WIN ? path.win32 : path.posix)
  return {
    platform,
    env,
    home,
    cwd: typeof options.cwd === 'string' && options.cwd !== '' ? options.cwd : process.cwd(),
    pathApi,
    spawn: options.spawn ?? nodeSpawn,
    exists: options.exists ?? existsSync,
    readdir: options.readdir ?? readdirSync,
    readFile: options.readFile ?? readFileSync,
    copyFile: options.copyFile ?? copyFileSync,
    realpath: options.realpath,
    /** Кэш иконок: свой у каждого host-окружения (в тестах не мешает). */
    iconCache: options.iconCache ?? new Map(),
  }
}

/** Значение переменной без учёта регистра ключа (Windows хранит `Path`). */
export function envValue(env, name) {
  const variables = env?.env ?? {}
  if (typeof variables[name] === 'string') return variables[name]
  const key = Object.keys(variables).find((item) => item.toLowerCase() === name.toLowerCase())
  return key === undefined ? '' : String(variables[key] ?? '')
}

/** `cmd.exe` для `.cmd`-обёрток; на POSIX не используется. */
export function comspec(env) {
  return envValue(env, 'ComSpec') || 'cmd.exe'
}

function isWindows(env) {
  return env.platform === WIN
}

/**
 * Развернуть шаблон пути: `%VAR%` на Windows, `~` и `$HOME` на POSIX.
 * Неизвестная переменная даёт пустую строку — кандидат пропускается.
 */
export function expandPathTemplate(env, template) {
  if (typeof template !== 'string' || template.trim() === '') return ''
  let value = template.trim()
  if (isWindows(env)) {
    for (let step = 0; step < 5; step += 1) {
      const match = /%([A-Za-z_()]+)%/.exec(value)
      if (match === null) break
      const replacement = envValue(env, match[1])
      if (replacement === '') return ''
      value = value.replace(match[0], replacement)
    }
    if (value.includes('%')) return ''
    return value
  }
  value = value.replace(/\$\{HOME\}/g, env.home).replace(/\$HOME/g, env.home)
  if (value === '~') return env.home
  if (value.startsWith('~/')) return env.pathApi.join(env.home, value.slice(2))
  return value.includes('$') ? '' : value
}

/** Каталоги поиска программ: PATH + стандартные каталоги платформы. */
export function searchDirs(env) {
  const separator = isWindows(env) ? ';' : ':'
  const raw = typeof envValue(env, 'PATH') === 'string' ? envValue(env, 'PATH') : ''
  const dirs = raw.split(separator).map((item) => item.trim()).filter((item) => item !== '')
  for (const dir of STANDARD_DIRS[env.platform] ?? []) dirs.push(dir)
  if (!isWindows(env) && env.home !== '') {
    dirs.push(env.pathApi.join(env.home, '.local', 'bin'))
    dirs.push(env.pathApi.join(env.home, 'bin'))
  }
  const seen = new Set()
  const unique = []
  for (const dir of dirs) {
    const key = isWindows(env) ? dir.toLowerCase() : dir
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(dir)
  }
  return unique
}

/** Имена файла с расширениями PATHEXT (Windows) или без них (POSIX). */
function commandNames(env, command) {
  if (!isWindows(env)) return [command]
  if (/\.[A-Za-z0-9]+$/.test(command)) return [command]
  const pathext = envValue(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD'
  const extensions = pathext.split(';').map((item) => item.trim()).filter((item) => item !== '')
  return [...extensions.map((extension) => command + extension), command]
}

/**
 * Найти исполняемый файл: аналог `where`/`which`, но без запуска процесса.
 * Сначала PATH платформы (включая стандартные каталоги macOS/Linux), потом
 * прямое совпадение, если команда уже содержит разделитель пути.
 * @returns {string} абсолютный путь или `''`
 */
export function findExecutable(env, command) {
  if (typeof command !== 'string' || command.trim() === '') return ''
  const value = command.trim()
  if (value.includes('/') || value.includes('\\')) {
    const expanded = expandPathTemplate(env, value)
    if (expanded === '') return ''
    return env.exists(expanded) ? expanded : ''
  }
  const names = commandNames(env, value)
  for (const dir of searchDirs(env)) {
    for (const name of names) {
      const candidate = env.pathApi.join(dir, name)
      if (env.exists(candidate)) return candidate
    }
  }
  return ''
}

/* ------------------------------------------------------------------ */
/* Команды открытия: чистые функции, их удобно проверять без запуска.  */
/* ------------------------------------------------------------------ */

/**
 * Цель для Explorer в виде file URI. Explorer сам разбирает командную строку
 * и делит поля по «,» и «=», поэтому эти символы кодируются (`%2C`, `%3D`) —
 * иначе путь `C:\a,b.txt` откроет не тот файл. Пробел/решётка/вопрос тоже
 * кодируются как положено в URI; не-ASCII остаётся литералами: Explorer не
 * понимает процентно закодированные не-ASCII и открывает «Документы».
 */
export function explorerTarget(env, target) {
  const value = String(target)
  const slashed = value.replace(/\\/g, '/')
  const prefix = !env.pathApi.isAbsolute(String(target))
    ? ''
    : (slashed.startsWith('//') ? 'file:' : 'file:///')
  return (prefix + slashed)
    .replace(/%/g, '%25')
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3F')
    .replace(/ /g, '%20')
    .replace(/,/g, '%2C')
    .replace(/=/g, '%3D')
}

/** Открыть файл или каталог в программе по умолчанию. */
export function openPathCommand(env, target) {
  if (isWindows(env)) return { command: 'explorer.exe', args: [explorerTarget(env, target)] }
  if (env.platform === DARWIN) return { command: 'open', args: [String(target)] }
  return { command: 'xdg-open', args: [String(target)] }
}

/** Показать файл в папке (Windows — с выделением, macOS — Finder). */
export function revealPathCommand(env, target) {
  const value = String(target)
  if (isWindows(env)) return { command: 'explorer.exe', args: ['/select,' + explorerTarget(env, value)] }
  if (env.platform === DARWIN) return { command: 'open', args: ['-R', value] }
  // В Linux файловые менеджеры не поддерживают выделение через xdg-open.
  return { command: 'xdg-open', args: [env.pathApi.dirname(value)] }
}

/** Открыть http(s)-ссылку в браузере по умолчанию. */
export function openUrlCommand(env, url) {
  const value = String(url)
  if (isWindows(env)) {
    // rundll32 — это ShellExecute без cmd.exe: URL не разбирается оболочкой.
    return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', value] }
  }
  if (env.platform === DARWIN) return { command: 'open', args: [value] }
  return { command: 'xdg-open', args: [value] }
}

/** Открыть файл конкретной программой (или .app-пакетом на macOS). */
export function openWithApplicationCommand(env, application, target) {
  const app = String(application)
  const value = String(target)
  if (isWindows(env)) {
    if (!/\.exe$/i.test(app)) return null
    return { command: app, args: [value] }
  }
  if (env.platform === DARWIN) return { command: 'open', args: ['-a', app, value] }
  return { command: app, args: [value] }
}

function describeError(error) {
  if (error === null || error === undefined) return 'неизвестная ошибка'
  if (typeof error === 'string') return error
  return String(error.message ?? error)
}

function firstLine(text) {
  const line = String(text ?? '').split(/\r?\n/).map((item) => item.trim()).find((item) => item !== '') ?? ''
  return line.length > 200 ? line.slice(0, 200) : line
}

/** Понятное сообщение, если команды открытия нет в системе. */
export function commandMissingMessage(env, command) {
  if (env.platform === LINUX) {
    return 'не найдена команда «' + command + '»: установите пакет xdg-utils или откройте путь вручную'
  }
  if (env.platform === DARWIN) {
    return 'не найдена системная команда «' + command + '»: откройте путь вручную'
  }
  return 'не найдена команда «' + command + '»: откройте путь вручную'
}

/**
 * Запустить программу и дождаться выхода (для коротких команд открытия).
 * Никакой оболочки: `command` и `args` передаются массивами.
 */
export function runCapture(env, command, args = [], options = {}) {
  const { cwd, timeoutMs = 60_000, input } = options
  let realCommand = command
  let realArgs = Array.isArray(args) ? args.slice() : []
  if (isWindows(env) && /\.(cmd|bat)$/i.test(realCommand)) {
    realArgs = ['/c', realCommand, ...realArgs]
    realCommand = comspec(env)
  }
  return new Promise((resolveRun) => {
    let child
    try {
      child = env.spawn(realCommand, realArgs, {
        cwd,
        windowsHide: true,
        shell: false,
        stdio: input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolveRun({ ok: false, code: null, stdout: '', stderr: '', error })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer = null
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      resolveRun(result)
    }
    timer = timeoutMs > 0
      ? setTimeout(() => {
        try { child.kill?.() } catch { /* процесс уже завершился */ }
        finish({ ok: false, code: null, stdout, stderr, timedOut: true, error: new Error('timeout') })
      }, timeoutMs)
      : null
    child?.stdout?.on?.('data', (chunk) => { stdout += String(chunk) })
    child?.stderr?.on?.('data', (chunk) => { stderr += String(chunk) })
    child?.once?.('error', (error) => finish({ ok: false, code: null, stdout, stderr, error }))
    child?.once?.('close', (code) => finish({ ok: code === 0, code, stdout, stderr }))
    if (input !== undefined && child?.stdin) {
      child.stdin.write(input, 'utf8')
      child.stdin.end()
    }
  })
}

/**
 * Запустить программу отдельно от host: редактор продолжает жить, host не ждёт.
 * `ok` выставляется по событию `spawn`, а не по коду выхода (Explorer на
 * Windows нередко завершается с кодом 1, хотя файл открыт).
 */
export function launchDetached(env, command, args = []) {
  return new Promise((resolveLaunch) => {
    let child
    try {
      child = env.spawn(command, Array.isArray(args) ? args : [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        shell: false,
      })
    } catch (error) {
      resolveLaunch({ ok: false, error })
      return
    }
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolveLaunch(result)
    }
    child?.once?.('error', (error) => finish({ ok: false, error }))
    child?.once?.('spawn', () => {
      try { child.unref?.() } catch { /* не критично */ }
      finish({ ok: true })
    })
  })
}

/** Запустить команду открытия: Windows — отдельно, POSIX — дождаться кода. */
async function runOpener(env, plan) {
  if (plan === null || plan === undefined) {
    return { ok: false, message: 'не удалось собрать команду открытия' }
  }
  if (isWindows(env)) {
    const launched = await launchDetached(env, plan.command, plan.args)
    if (launched.ok) return { ok: true, command: plan.command }
    if (launched.error?.code === 'ENOENT') {
      return { ok: false, command: plan.command, missing: true, message: commandMissingMessage(env, plan.command) }
    }
    return { ok: false, command: plan.command, message: 'не удалось запустить ' + plan.command + ': ' + describeError(launched.error) }
  }
  const result = await runCapture(env, plan.command, plan.args, { timeoutMs: 5000 })
  if (result.error?.code === 'ENOENT') {
    return { ok: false, command: plan.command, missing: true, message: commandMissingMessage(env, plan.command) }
  }
  if (result.timedOut) {
    // Команда запущена, но ждёт приложение (бывает у xdg-open): считаем успехом.
    return { ok: true, command: plan.command, timedOut: true }
  }
  if (result.ok) return { ok: true, command: plan.command }
  const detail = firstLine(result.stderr) || firstLine(result.stdout)
  return {
    ok: false,
    command: plan.command,
    message: 'не удалось открыть: ' + (detail || 'команда «' + plan.command + '» завершилась с ошибкой'),
  }
}

/** Открыть файл или каталог программой по умолчанию. */
export function openPath(env, target) {
  return runOpener(env, openPathCommand(env, target))
}

/** Показать файл в папке. */
export function revealPath(env, target) {
  return runOpener(env, revealPathCommand(env, target))
}

/** Открыть http(s)-ссылку. */
export function openUrl(env, url) {
  return runOpener(env, openUrlCommand(env, url))
}

/** Открыть файл выбранной программой. */
export async function openWithApplication(env, application, target) {
  const plan = openWithApplicationCommand(env, application, target)
  if (plan === null) return { ok: false, message: 'программа не найдена' }
  if (env.platform === LINUX) {
    const launched = await launchDetached(env, plan.command, plan.args)
    if (launched.ok) return { ok: true }
    return { ok: false, message: 'не удалось запустить программу: ' + describeError(launched.error) }
  }
  return runOpener(env, plan)
}

/** Доступна ли программа для «открыть с помощью». */
export function applicationAvailable(env, application) {
  if (typeof application !== 'string' || application.trim() === '') return false
  const value = application.trim()
  if (!env.exists(value)) return false
  // На Windows запускаем только .exe; на macOS это может быть .app-пакет,
  // на Linux — исполняемый файл, выбранный человеком.
  return isWindows(env) ? /\.exe$/i.test(value) : true
}

/**
 * Проверка http(s)-ссылки до запуска команды. Кавычки, `<`, `>`, `|`, `^`,
 * обратный слэш и управляющие символы запрещены: даже без оболочки это
 * защищает от неожиданной трактовки аргумента.
 */
export function isSafeHttpUrl(value) {
  if (typeof value !== 'string') return false
  const url = value.trim()
  if (!/^https?:\/\//i.test(url)) return false
  // Кавычки, угловые скобки, обратный слэш, управляющие символы и подстановка
  // команд `$(` запрещены: даже без оболочки не даём аргументу измениться.
  if (/[\s"'`<>|\\^\u0000-\u001f\u007f]/.test(url)) return false
  if (url.includes('$(')) return false
  return true
}

/* ------------------------------------------------------------------ */
/* Буфер обмена                                                        */
/* ------------------------------------------------------------------ */

/** Команда копирования текста: PowerShell только на Windows. */
export function clipboardPlan(env) {
  if (isWindows(env)) {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value ([Console]::In.ReadToEnd())'],
    }
  }
  if (env.platform === DARWIN) return { command: 'pbcopy', args: [] }
  const candidates = [
    { command: 'wl-copy', args: [] },
    { command: 'xclip', args: ['-selection', 'clipboard'] },
    { command: 'xsel', args: ['--clipboard', '--input'] },
  ]
  for (const candidate of candidates) {
    const found = findExecutable(env, candidate.command)
    if (found !== '') return { command: found, args: candidate.args }
  }
  return null
}

/** Положить текст в буфер обмена. */
export function copyToClipboard(env, text) {
  return new Promise((resolveCopy) => {
    const plan = clipboardPlan(env)
    if (plan === null) {
      resolveCopy(false)
      return
    }
    let child
    try {
      child = env.spawn(plan.command, plan.args, {
        windowsHide: true,
        shell: false,
        stdio: ['pipe', 'ignore', 'ignore'],
      })
    } catch {
      resolveCopy(false)
      return
    }
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolveCopy(value)
    }
    child?.once?.('error', () => finish(false))
    child?.once?.('close', (code) => finish(code === 0))
    try {
      child?.stdin?.write?.(String(text), 'utf8')
      child?.stdin?.end?.()
    } catch {
      finish(false)
    }
  })
}

/* ------------------------------------------------------------------ */
/* Диалоги выбора файла и сохранения                                   */
/* ------------------------------------------------------------------ */

/** Экранировать строку для AppleScript. */
export function appleScriptString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ')
}

function isDialogCancel(result) {
  if (result.ok) return false
  const text = String(result.stderr ?? '')
  return text.includes('cancel') || text.includes('(-128)') || text.includes('отмен')
}

/** Первая непустая строка stdout (пути с кириллицей — только UTF-8). */
function lastOutputLine(result) {
  const lines = String(result.stdout ?? '').split(/\r?\n/).map((item) => item.trim()).filter((item) => item !== '')
  return lines.length === 0 ? '' : lines[lines.length - 1]
}

/**
 * Диалог выбора программы. Windows — PowerShell OpenFileDialog, macOS —
 * `osascript choose application`, Linux — понятный отказ без вызова cmd.
 * @returns {Promise<{ok: boolean, path?: string, message: string, canceled?: boolean}>}
 */
export async function chooseApplication(env) {
  if (isWindows(env)) {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      "$dialog.Title = 'Выберите редактор'",
      "$dialog.Filter = 'Программы (*.exe)|*.exe'",
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dialog.FileName }',
    ].join(String.fromCharCode(10))
    const result = await runCapture(env, 'powershell.exe', ['-NoProfile', '-STA', '-Command', script], { timeoutMs: 120_000 })
    const chosen = lastOutputLine(result)
    if (chosen === '') return { ok: false, canceled: true, message: 'программа не выбрана' }
    return { ok: true, path: chosen, message: '' }
  }
  if (env.platform === DARWIN) {
    const script = 'POSIX path of (choose application with prompt "Выберите редактор")'
    const result = await runCapture(env, 'osascript', ['-e', script], { timeoutMs: 120_000 })
    const chosen = lastOutputLine(result).replace(/\/+$/, '')
    if (chosen === '') {
      return { ok: false, canceled: true, message: isDialogCancel(result) ? 'выбор программы отменён' : 'программа не выбрана' }
    }
    return { ok: true, path: chosen, message: '' }
  }
  return {
    ok: false,
    unsupported: true,
    message: 'диалог выбора программы недоступен на Linux: добавьте программу в ~/.dsh/dsh-cards/editors.json',
  }
}

/**
 * Диалог «Сохранить как». Windows — PowerShell SaveFileDialog + Copy-Item,
 * macOS — `osascript choose file name` + копирование в Node, Linux — понятный
 * отказ без вызова cmd/PowerShell.
 * @returns {Promise<{ok: boolean, message: string, target?: string}>}
 */
export async function saveFileDialog(env, sourcePath) {
  const source = String(sourcePath)
  if (isWindows(env)) {
    const escaped = source.replace(/'/g, "''")
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
      '$dialog = New-Object System.Windows.Forms.SaveFileDialog',
      "$dialog.Title = 'Сохранить файл'",
      "$dialog.FileName = Split-Path -Leaf '" + escaped + "'",
      'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
      '  try {',
      "    Copy-Item -LiteralPath '" + escaped + "' -Destination $dialog.FileName -Force -ErrorAction Stop",
      "    Write-Output 'saved'",
      '  } catch {',
      "    Write-Output ('failed: ' + $_.Exception.Message)",
      '  }',
      '} else {',
      "  Write-Output 'canceled'",
      '}',
    ].join(String.fromCharCode(10))
    const result = await runCapture(env, 'powershell.exe', ['-NoProfile', '-STA', '-Command', script], { timeoutMs: 120_000 })
    const answer = lastOutputLine(result)
    if (answer === 'saved') return { ok: true, message: 'файл сохранён' }
    if (answer === 'canceled') return { ok: false, message: 'сохранение отменено' }
    if (answer.startsWith('failed')) {
      return { ok: false, message: 'не удалось сохранить файл: ' + answer.slice('failed:'.length).trim() }
    }
    if (result.error?.code === 'ENOENT') {
      return { ok: false, message: 'не найден PowerShell: диалог сохранения недоступен' }
    }
    return { ok: false, message: 'не удалось открыть диалог сохранения' }
  }
  if (env.platform === DARWIN) {
    const leaf = env.pathApi.basename(source)
    const script = 'POSIX path of (choose file name with prompt "Сохранить файл" default name "' + appleScriptString(leaf) + '")'
    const result = await runCapture(env, 'osascript', ['-e', script], { timeoutMs: 120_000 })
    const chosen = lastOutputLine(result)
    if (chosen === '') {
      return { ok: false, message: isDialogCancel(result) ? 'сохранение отменено' : 'не удалось открыть диалог сохранения' }
    }
    try {
      env.copyFile(source, chosen)
      return { ok: true, message: 'файл сохранён', target: chosen }
    } catch (error) {
      return { ok: false, message: 'не удалось сохранить файл: ' + describeError(error) }
    }
  }
  return {
    ok: false,
    unsupported: true,
    message: 'сохранение через диалог недоступно на Linux: скопируйте файл вручную',
  }
}

/* ------------------------------------------------------------------ */
/* Иконки и ассоциации (только Windows)                                */
/* ------------------------------------------------------------------ */

function cacheGet(env, key) {
  return env.iconCache instanceof Map ? env.iconCache.get(key) : undefined
}

function cacheSet(env, key, value) {
  if (env.iconCache instanceof Map) env.iconCache.set(key, value)
}

/** PNG-иконка приложения как data URL; на macOS/Linux иконок нет. */
export async function extractIcon(env, exePath) {
  if (!isWindows(env)) return ''
  if (typeof exePath !== 'string' || exePath === '' || !env.exists(exePath)) return ''
  const key = 'exe:' + exePath
  const cached = cacheGet(env, key)
  if (cached !== undefined) return cached
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    "$icon = [System.Drawing.Icon]::ExtractAssociatedIcon('" + exePath.replace(/'/g, "''") + "')",
    'if ($icon -eq $null) { return }',
    '$bitmap = $icon.ToBitmap()',
    '$stream = New-Object System.IO.MemoryStream',
    '$bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)',
    '[Convert]::ToBase64String($stream.ToArray())',
  ].join(String.fromCharCode(10))
  const result = await runCapture(env, 'powershell.exe', ['-NoProfile', '-Command', script], { timeoutMs: 20_000 })
  const base64 = String(result.stdout ?? '').trim()
  const icon = result.ok && base64 !== '' ? 'data:image/png;base64,' + base64 : ''
  cacheSet(env, key, icon)
  return icon
}

/** Иконка файла или программы, связанной с ним (только Windows). */
export async function fileIcon(env, filePath) {
  if (!isWindows(env)) return ''
  if (typeof filePath !== 'string' || filePath === '' || !env.exists(filePath)) return ''
  const key = 'file:' + filePath
  const cached = cacheGet(env, key)
  if (cached !== undefined) return cached
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    "$icon = [System.Drawing.Icon]::ExtractAssociatedIcon('" + filePath.replace(/'/g, "''") + "')",
    'if ($icon -eq $null) { return }',
    '$bitmap = $icon.ToBitmap()',
    '$stream = New-Object System.IO.MemoryStream',
    '$bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)',
    '[Convert]::ToBase64String($stream.ToArray())',
  ].join(String.fromCharCode(10))
  const result = await runCapture(env, 'powershell.exe', ['-NoProfile', '-Command', script], { timeoutMs: 20_000 })
  const base64 = String(result.stdout ?? '').trim()
  const icon = result.ok && base64 !== '' ? 'data:image/png;base64,' + base64 : ''
  cacheSet(env, key, icon)
  return icon
}

/** Команда открытия по умолчанию для расширения (UserChoice + реестр). */
export function defaultCommandFor(env, extension) {
  if (!isWindows(env)) return Promise.resolve('')
  // В PowerShell-скрипт уходит только простое расширение: без кавычек и
  // разделителей, которые могли бы попасть в `cmd /c assoc`.
  if (!/^\.[A-Za-z0-9]+$/.test(String(extension))) return Promise.resolve('')
  const script = [
    "$ext = '" + String(extension).replace(/'/g, "''") + "'",
    "$key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\' + $ext + '\\UserChoice'",
    '$prog = (Get-ItemProperty $key -ErrorAction SilentlyContinue).ProgId',
    "if (-not $prog) { $line = (& cmd.exe /c \"assoc $ext\" 2>$null); if ($line -match '=') { $prog = ($line -split '=', 2)[1].Trim() } }",
    'if (-not $prog) { return }',
    "$cmdKey = 'Registry::HKEY_CLASSES_ROOT\\' + $prog + '\\shell\\open\\command'",
    '$cmd = (Get-ItemProperty $cmdKey -ErrorAction SilentlyContinue)."(default)"',
    'if (-not $cmd) { $ft = (& cmd.exe /c "ftype $prog" 2>$null); if ($ft -match "=") { $cmd = ($ft -split "=", 2)[1].Trim() } }',
    'if ($cmd) { Write-Output $cmd }',
  ].join(String.fromCharCode(10))
  return runCapture(env, 'powershell.exe', ['-NoProfile', '-Command', script], { timeoutMs: 15_000 })
    .then((result) => (result.ok ? String(result.stdout ?? '').trim() : ''))
}

/** Программа по умолчанию для файла: имя, exe и иконка. */
export async function defaultAppFor(env, filePath) {
  const fallback = { name: 'Открыть (по умолчанию)', exe: '', icon: await fileIcon(env, filePath) }
  if (!isWindows(env)) return fallback
  try {
    const extension = env.pathApi.extname(String(filePath))
    if (extension === '') return fallback
    const command = await defaultCommandFor(env, extension)
    if (command === '') return fallback
    const quoted = /"([^"]+?\.exe)"/i.exec(command)
    const plain = quoted === null ? /([A-Za-z]:\\[^"]+?\.exe)/i.exec(command) : null
    const exePath = quoted !== null ? quoted[1] : plain !== null ? plain[1] : ''
    const base = exePath === '' ? '' : (String(exePath).split(/[\\/]/).pop()?.replace(/\.exe$/i, '').toLowerCase() ?? '')
    const icon = exePath === '' ? await fileIcon(env, filePath) : (await extractIcon(env, exePath)) || (await fileIcon(env, filePath))
    return { name: APP_NAMES[base] ?? (base === '' ? fallback.name : base), exe: exePath, icon }
  } catch {
    return fallback
  }
}

/** Есть ли ассоциация для расширения (Windows); на macOS/Linux — не нужно. */
export function hasFileAssociation(env, filePath) {
  if (!isWindows(env)) return Promise.resolve(true)
  const match = /\.([A-Za-z0-9]+)$/.exec(String(filePath))
  if (match === null) return Promise.resolve(false)
  return runCapture(env, comspec(env), ['/c', 'assoc', '.' + match[1]], { timeoutMs: 8000 }).then((result) => {
    const text = String(result.stdout ?? '').trim()
    return result.ok && text !== '' && !text.includes('not found') && !text.includes('не найден')
  })
}

/** Все приложения из системного списка «Открыть с помощью» (Windows). */
export async function appsForFile(env, filePath) {
  if (!isWindows(env)) return []
  try {
    const extension = env.pathApi.extname(String(filePath))
    if (extension === '') return []
    if (!env.exists(APPS_SCRIPT)) return []
    const result = await runCapture(env, 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', APPS_SCRIPT, '-Extension', extension], { timeoutMs: 30_000 })
    const text = String(result.stdout ?? '').trim()
    if (!result.ok || text === '') return []
    const parsed = JSON.parse(text)
    const items = Array.isArray(parsed) ? parsed : [parsed]
    const apps = []
    for (const item of items) {
      if (item === null || typeof item !== 'object') continue
      const command = typeof item.command === 'string' ? item.command.trim() : ''
      const iconPath = typeof item.iconPath === 'string' ? item.iconPath.trim() : ''
      let exePath = command.toLowerCase().endsWith('.exe') && env.exists(command) ? command : ''
      if (exePath === '' && iconPath.toLowerCase().endsWith('.exe') && env.exists(iconPath)) exePath = iconPath
      if (exePath === '') continue
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      if (name === '') continue
      const inlineIcon = typeof item.icon === 'string' && item.icon.startsWith('data:') ? item.icon : ''
      const icon = inlineIcon !== '' ? inlineIcon : await extractIcon(env, exePath)
      apps.push({ path: exePath, name, icon })
    }
    return apps
  } catch {
    return []
  }
}

/* ------------------------------------------------------------------ */
/* CLI DeepSeek Harness                                                */
/* ------------------------------------------------------------------ */

/**
 * Кандидаты пути к CLI по платформе: на Windows — установщик в
 * `LOCALAPPDATA`/`Program Files`, на macOS — стандартные каталоги и
 * `Library/Application Support`, на Linux — `/usr/local/bin` и `~/.local/bin`.
 */
export function cliCandidates(env) {
  const join = (...parts) => env.pathApi.join(...parts)
  if (isWindows(env)) {
    const localAppData = envValue(env, 'LOCALAPPDATA')
    const programFiles = envValue(env, 'PROGRAMFILES')
    const programFilesX86 = envValue(env, 'PROGRAMFILES(X86)')
    return [
      localAppData === '' ? '' : join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      programFiles === '' ? '' : join(programFiles, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
      programFilesX86 === '' ? '' : join(programFilesX86, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'),
    ].filter((item) => item !== '')
  }
  if (env.platform === DARWIN) {
    return [
      '/usr/local/bin/dsh',
      '/opt/homebrew/bin/dsh',
      join(env.home, '.local', 'bin', 'dsh'),
      join(env.home, 'Library', 'Application Support', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh'),
      '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh',
    ]
  }
  return [
    '/usr/local/bin/dsh',
    '/usr/bin/dsh',
    join(env.home, '.local', 'bin', 'dsh'),
    '/opt/DeepSeek Harness/resources/runtime/cli/bin/dsh',
  ]
}

/** Найти CLI: сначала известные места, затем PATH (аналог `where`/`which`). */
export function findCli(env) {
  for (const candidate of cliCandidates(env)) {
    if (env.exists(candidate)) return candidate
  }
  return findExecutable(env, 'dsh')
}

/** Подсказка, где искать CLI, для понятной ошибки. */
export function cliNotFoundMessage(env) {
  if (isWindows(env)) {
    return 'CLI DeepSeek Harness не найден: проверьте `%LOCALAPPDATA%\\Programs\\DeepSeek Harness` и PATH'
  }
  if (env.platform === DARWIN) {
    return 'CLI DeepSeek Harness не найден: искал dsh в PATH, /usr/local/bin, /opt/homebrew/bin и Library/Application Support'
  }
  return 'CLI DeepSeek Harness не найден: искал dsh в PATH, /usr/local/bin, /usr/bin и ~/.local/bin'
}
