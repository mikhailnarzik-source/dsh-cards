/**
 * Редакторы `dsh-cards`: список установленных, поиск в PATH и запуск.
 *
 * Раньше здесь был Windows-only код: `where` через `cmd.exe`, `.exe` рядом с
 * `.cmd`-обёрткой, `%LOCALAPPDATA%`/`%PROGRAMFILES%`. Теперь у каждого
 * редактора пути на all три платформы:
 *
 * - Windows — `%LOCALAPPDATA%`/`%PROGRAMFILES%` (как было);
 * - macOS — `/Applications/<Название>.app/Contents/...` (CLI-шим внутри
 *   пакета) и `~/Applications/...`;
 * - Linux — стандартные `/usr/bin`, `/usr/share`, `/snap/bin` + PATH.
 *
 * Поиск в PATH — сканирование каталогов (аналог `where`/`which`) без запуска
 * процесса и без оболочки. Запуск — `spawn` с массивом аргументов:
 * `.exe` напрямую, `.cmd`-обёртка Windows через `cmd /c` (иначе не запустить),
 * macOS/Linux — бинарь как есть.
 */
import {
  comspec,
  envValue,
  expandPathTemplate,
  findExecutable,
  launchDetached,
  openWithApplication,
} from './platform.mjs'

const WIN = 'win32'
const DARWIN = 'darwin'

/**
 * Встроенный список редакторов.
 *
 * `command` — имя в PATH; `commands` — переопределение по платформам;
 * `exe` — подсказка для поиска настоящего `.exe` рядом с `.cmd`-обёрткой
 * на Windows и для иконки; `paths` — прямые пути установки по платформам;
 * `platforms` — ограничение списка (по умолчанию все платформы).
 */
const BUILTIN_EDITORS = [
  {
    id: 'vscode',
    name: 'VS Code',
    command: 'code',
    exe: 'Code.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/Microsoft VS Code/Code.exe', '%PROGRAMFILES%/Microsoft VS Code/Code.exe'],
      darwin: [
        '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
        '~/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      ],
      linux: ['/usr/share/code/code', '/usr/bin/code', '/snap/bin/code'],
    },
  },
  {
    id: 'vscode-insiders',
    name: 'VS Code Insiders',
    command: 'code-insiders',
    exe: 'Code - Insiders.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/Microsoft VS Code Insiders/Code - Insiders.exe'],
      darwin: ['/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code-insiders'],
      linux: ['/usr/bin/code-insiders'],
    },
  },
  {
    id: 'vscodium',
    name: 'VSCodium',
    command: 'codium',
    exe: 'VSCodium.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/VSCodium/VSCodium.exe'],
      darwin: ['/Applications/VSCodium.app/Contents/Resources/app/bin/codium'],
      linux: ['/usr/bin/codium', '/snap/bin/codium'],
    },
  },
  {
    id: 'cursor',
    name: 'Cursor',
    command: 'cursor',
    exe: 'Cursor.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/cursor/Cursor.exe'],
      darwin: ['/Applications/Cursor.app/Contents/Resources/app/bin/cursor'],
      linux: ['/usr/bin/cursor', '/snap/bin/cursor'],
    },
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    command: 'windsurf',
    exe: 'Windsurf.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/Windsurf/Windsurf.exe'],
      darwin: ['/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf'],
      linux: [],
    },
  },
  {
    id: 'trae',
    name: 'Trae',
    command: 'trae',
    exe: 'Trae.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/Trae/Trae.exe'],
      darwin: ['/Applications/Trae.app/Contents/Resources/app/bin/trae'],
      linux: [],
    },
  },
  {
    id: 'zed',
    name: 'Zed',
    command: 'zed',
    exe: 'Zed.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/Programs/Zed/Zed.exe'],
      darwin: ['/Applications/Zed.app/Contents/MacOS/zed'],
      linux: ['/usr/bin/zed', '/usr/local/bin/zed'],
    },
  },
  {
    id: 'sublime',
    name: 'Sublime Text',
    command: 'subl',
    exe: 'sublime_text.exe',
    paths: {
      win32: ['%PROGRAMFILES%/Sublime Text/sublime_text.exe', '%PROGRAMFILES%/Sublime Text 3/sublime_text.exe'],
      darwin: ['/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl'],
      linux: ['/usr/bin/subl', '/opt/sublime_text/sublime_text'],
    },
  },
  {
    id: 'notepadpp',
    name: 'Notepad++',
    command: 'notepad++',
    exe: 'notepad++.exe',
    platforms: [WIN],
    paths: {
      win32: ['%PROGRAMFILES%/Notepad++/notepad++.exe', '%PROGRAMFILES(x86)%/Notepad++/notepad++.exe'],
    },
  },
  {
    id: 'notepad3',
    name: 'Notepad3',
    command: 'Notepad3',
    exe: 'Notepad3.exe',
    platforms: [WIN],
    paths: {
      win32: ['%PROGRAMFILES%/Notepad3/Notepad3.exe'],
    },
  },
  {
    id: 'atom',
    name: 'Atom',
    command: 'atom',
    exe: 'atom.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/atom/atom.exe'],
      darwin: ['/Applications/Atom.app/Contents/Resources/app/atom.sh'],
      linux: ['/usr/bin/atom'],
    },
  },
  {
    id: 'brackets',
    name: 'Brackets',
    command: 'brackets',
    exe: 'Brackets.exe',
    platforms: [WIN],
    paths: {
      win32: ['%PROGRAMFILES%/Brackets/Brackets.exe'],
    },
  },
  {
    id: 'idea',
    name: 'IntelliJ IDEA',
    command: 'idea',
    commands: { win32: 'idea64' },
    exe: 'idea64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/IntelliJ IDEA.app/Contents/MacOS/idea', '~/Applications/IntelliJ IDEA.app/Contents/MacOS/idea'],
      linux: ['/usr/bin/idea', '/snap/bin/idea', '/opt/idea/bin/idea.sh'],
    },
  },
  {
    id: 'pycharm',
    name: 'PyCharm',
    command: 'pycharm',
    commands: { win32: 'pycharm64' },
    exe: 'pycharm64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/PyCharm.app/Contents/MacOS/pycharm', '~/Applications/PyCharm.app/Contents/MacOS/pycharm'],
      linux: ['/usr/bin/pycharm', '/snap/bin/pycharm', '/opt/pycharm/bin/pycharm.sh'],
    },
  },
  {
    id: 'webstorm',
    name: 'WebStorm',
    command: 'webstorm',
    commands: { win32: 'webstorm64' },
    exe: 'webstorm64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/WebStorm.app/Contents/MacOS/webstorm'],
      linux: ['/usr/bin/webstorm', '/snap/bin/webstorm'],
    },
  },
  {
    id: 'phpstorm',
    name: 'PhpStorm',
    command: 'phpstorm',
    commands: { win32: 'phpstorm64' },
    exe: 'phpstorm64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/PhpStorm.app/Contents/MacOS/phpstorm'],
      linux: ['/usr/bin/phpstorm', '/snap/bin/phpstorm'],
    },
  },
  {
    id: 'goland',
    name: 'GoLand',
    command: 'goland',
    commands: { win32: 'goland64' },
    exe: 'goland64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/GoLand.app/Contents/MacOS/goland'],
      linux: ['/usr/bin/goland', '/snap/bin/goland'],
    },
  },
  {
    id: 'clion',
    name: 'CLion',
    command: 'clion',
    commands: { win32: 'clion64' },
    exe: 'clion64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/CLion.app/Contents/MacOS/clion'],
      linux: ['/usr/bin/clion', '/snap/bin/clion'],
    },
  },
  {
    id: 'rider',
    name: 'Rider',
    command: 'rider',
    commands: { win32: 'rider64' },
    exe: 'rider64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/Rider.app/Contents/MacOS/rider'],
      linux: ['/usr/bin/rider', '/snap/bin/rider'],
    },
  },
  {
    id: 'rubymine',
    name: 'RubyMine',
    command: 'rubymine',
    commands: { win32: 'rubymine64' },
    exe: 'rubymine64.exe',
    paths: {
      win32: [],
      darwin: ['/Applications/RubyMine.app/Contents/MacOS/rubymine'],
      linux: ['/usr/bin/rubymine', '/snap/bin/rubymine'],
    },
  },
  {
    id: 'android-studio',
    name: 'Android Studio',
    command: 'studio',
    commands: { win32: 'studio64' },
    exe: 'studio64.exe',
    paths: {
      win32: ['%PROGRAMFILES%/Android/Android Studio/bin/studio64.exe'],
      darwin: ['/Applications/Android Studio.app/Contents/MacOS/studio'],
      linux: ['/usr/bin/android-studio', '/opt/android-studio/bin/studio.sh'],
    },
  },
  {
    id: 'visualstudio',
    name: 'Visual Studio',
    command: 'devenv',
    exe: 'devenv.exe',
    platforms: [WIN],
    paths: { win32: [] },
  },
  {
    id: 'vim',
    name: 'Vim',
    command: 'vim',
    exe: 'vim.exe',
    paths: { win32: [], darwin: ['/usr/bin/vim'], linux: ['/usr/bin/vim'] },
  },
  {
    id: 'neovim',
    name: 'Neovim',
    command: 'nvim',
    exe: 'nvim.exe',
    paths: {
      win32: ['%LOCALAPPDATA%/nvim/bin/nvim.exe', '%PROGRAMFILES%/Neovim/bin/nvim.exe'],
      darwin: ['/opt/homebrew/bin/nvim', '/usr/local/bin/nvim'],
      linux: ['/usr/bin/nvim'],
    },
  },
  {
    id: 'emacs',
    name: 'Emacs',
    command: 'emacs',
    exe: 'emacs.exe',
    paths: { win32: [], darwin: ['/Applications/Emacs.app/Contents/MacOS/Emacs'], linux: ['/usr/bin/emacs'] },
  },
  {
    id: 'notepad',
    name: 'Блокнот',
    command: 'notepad',
    exe: 'notepad.exe',
    platforms: [WIN],
    paths: { win32: [] },
  },
  {
    id: 'textedit',
    name: 'TextEdit',
    command: '',
    platforms: [DARWIN],
    paths: {
      darwin: ['/System/Applications/TextEdit.app/Contents/MacOS/TextEdit', '/Applications/TextEdit.app/Contents/MacOS/TextEdit'],
    },
  },
  {
    id: 'gedit',
    name: 'gedit',
    command: 'gedit',
    platforms: ['linux'],
    paths: { linux: ['/usr/bin/gedit'] },
  },
  {
    id: 'kate',
    name: 'Kate',
    command: 'kate',
    platforms: ['linux'],
    paths: { linux: ['/usr/bin/kate'] },
  },
]

/** Подсказки сканирования папок установки Windows. */
const SCAN_HINTS = [
  { match: /microsoft vs code/i, id: 'vscode-scanned', name: 'VS Code' },
  { match: /vscodium/i, id: 'vscodium-scanned', name: 'VSCodium' },
  { match: /cursor/i, id: 'cursor-scanned', name: 'Cursor' },
  { match: /windsurf/i, id: 'windsurf-scanned', name: 'Windsurf' },
  { match: /zed/i, id: 'zed-scanned', name: 'Zed' },
  { match: /sublime/i, id: 'sublime-scanned', name: 'Sublime Text' },
  { match: /notepad\+\+/i, id: 'notepadpp-scanned', name: 'Notepad++' },
  { match: /notepad3/i, id: 'notepad3-scanned', name: 'Notepad3' },
  { match: /neovim/i, id: 'neovim-scanned', name: 'Neovim' },
  { match: /jetbrains/i, id: 'jetbrains-scanned', name: 'JetBrains' },
  { match: /android studio/i, id: 'studio-scanned', name: 'Android Studio' },
  { match: /atom/i, id: 'atom-scanned', name: 'Atom' },
  { match: /brackets/i, id: 'brackets-scanned', name: 'Brackets' },
]

/** Команда редактора для платформы. */
export function editorCommand(env, editor) {
  const override = editor?.commands?.[env.platform]
  if (typeof override === 'string' && override !== '') return override
  return typeof editor?.command === 'string' ? editor.command : ''
}

/** Прямые пути установки редактора для платформы (уже развёрнутые). */
export function editorPaths(env, editor) {
  const paths = []
  const platformPaths = editor?.paths
  if (Array.isArray(platformPaths)) {
    paths.push(...platformPaths)
  } else if (platformPaths !== null && typeof platformPaths === 'object') {
    const list = platformPaths[env.platform]
    if (Array.isArray(list)) paths.push(...list)
  }
  const expanded = []
  for (const template of paths) {
    const value = expandPathTemplate(env, template)
    if (value !== '') expanded.push(value)
  }
  return expanded
}

/** Найти путь запуска редактора: PATH, затем прямые пути установки. */
export function resolveEditor(env, editor) {
  const command = editorCommand(env, editor)
  if (command !== '') {
    const found = findExecutable(env, command)
    if (found !== '') return found
  }
  for (const candidate of editorPaths(env, editor)) {
    if (env.exists(candidate)) return candidate
  }
  return ''
}

/**
 * Настоящий `.exe` для Windows-обёртки `.cmd`/`.bat`: ищем рядом и выше
 * (VS Code: `<...>/bin/code.cmd` → `<...>/Code.exe`). На macOS/Linux пусто:
 * там бинарь запускается напрямую.
 */
export function resolveLaunchExecutable(env, launch) {
  if (env.platform !== WIN || typeof launch !== 'string' || launch === '') return ''
  if (/\.exe$/i.test(launch)) return launch
  if (!/\.(cmd|bat)$/i.test(launch)) return ''
  const hint = findExeUp(env, env.pathApi.dirname(launch), 3)
  return hint
}

function findExeUp(env, dir, depth) {
  if (depth < 0 || dir === '') return ''
  let entries = []
  try {
    entries = env.readdir(dir, { withFileTypes: true })
  } catch {
    return depth === 0 ? '' : findExeUp(env, env.pathApi.dirname(dir), depth - 1)
  }
  const list = Array.isArray(entries) ? entries : []
  for (const entry of list) {
    const name = String(entry?.name ?? '')
    if (!name.toLowerCase().endsWith('.exe')) continue
    const isFile = typeof entry?.isFile === 'function' ? entry.isFile() : true
    if (!isFile) continue
    return env.pathApi.join(dir, name)
  }
  return depth === 0 ? '' : findExeUp(env, env.pathApi.dirname(dir), depth - 1)
}

/** Пользовательские редакторы из `~/.dsh/dsh-cards/editors.json`. */
export function customEditors(env) {
  try {
    const file = env.pathApi.join(env.home, '.dsh', 'dsh-cards', 'editors.json')
    if (!env.exists(file)) return []
    const parsed = JSON.parse(env.readFile(file, 'utf8'))
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.editors) ? parsed.editors : []
    return list
      .filter((item) => item !== null && typeof item === 'object' && typeof item.command === 'string' && item.command !== '')
      .map((item) => ({
        id: typeof item.id === 'string' && item.id !== '' ? item.id : item.command,
        name: typeof item.name === 'string' && item.name !== '' ? item.name : item.command,
        command: item.command,
        exe: typeof item.exe === 'string' ? item.exe : item.command,
        paths: Array.isArray(item.paths) ? item.paths.filter((value) => typeof value === 'string') : [],
      }))
  } catch {
    return []
  }
}

/** Найти `.exe` в папке на глубине до двух уровней (сканирование Windows). */
function findExecutableInDir(env, dir) {
  let entries = []
  try {
    entries = env.readdir(dir, { withFileTypes: true })
  } catch {
    return ''
  }
  const list = Array.isArray(entries) ? entries : []
  for (const entry of list) {
    const isFile = typeof entry?.isFile === 'function' ? entry.isFile() : false
    if (!isFile) continue
    const name = String(entry?.name ?? '')
    if (!name.toLowerCase().endsWith('.exe')) continue
    return env.pathApi.join(dir, name)
  }
  for (const entry of list) {
    const isDirectory = typeof entry?.isDirectory === 'function' ? entry.isDirectory() : false
    if (!isDirectory) continue
    const nested = findExecutableInDir(env, env.pathApi.join(dir, String(entry.name)))
    if (nested !== '') return nested
  }
  return ''
}

/** Просканировать типовые папки установки (только Windows, как раньше). */
export function scanEditorFolders(env) {
  if (env.platform !== WIN) return []
  const localAppData = envValue(env, 'LOCALAPPDATA')
  const roots = [
    envValue(env, 'PROGRAMFILES'),
    envValue(env, 'PROGRAMFILES(X86)'),
    localAppData === '' ? '' : env.pathApi.join(localAppData, 'Programs'),
  ].filter((root) => root !== '')
  const found = []
  for (const root of roots) {
    let entries = []
    try {
      entries = env.readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of Array.isArray(entries) ? entries : []) {
      const isDirectory = typeof entry?.isDirectory === 'function' ? entry.isDirectory() : false
      if (!isDirectory) continue
      const hint = SCAN_HINTS.find((item) => item.match.test(String(entry.name)))
      if (hint === undefined) continue
      const exe = findExecutableInDir(env, env.pathApi.join(root, String(entry.name)))
      if (exe === '') continue
      if (found.some((editor) => editor.path === exe)) continue
      found.push({ id: hint.id + '-' + found.length, name: hint.name, command: exe, exe, paths: [exe], path: exe })
    }
  }
  return found
}

/** Состояние подбора редакторов для одного host-маршрута. */
export function createEditorState() {
  return {
    scanned: [],
    scannedFolders: false,
    custom: [],
    lastEditorId: '',
  }
}

/** Все редакторы: встроенные, найденные сканированием и свои. */
export function allEditors(env, state) {
  const builtin = BUILTIN_EDITORS.filter((editor) => {
    if (!Array.isArray(editor.platforms)) return true
    return editor.platforms.includes(env.platform)
  })
  if (state.scannedFolders !== true) {
    state.scanned = scanEditorFolders(env)
    state.scannedFolders = true
  }
  const custom = [...customEditors(env), ...state.custom]
  return [...builtin, ...state.scanned, ...custom]
}

/** Список установленных редакторов: `{ id, name, launch, executable }`. */
export function detectEditors(env, state) {
  const found = []
  const seen = new Set()
  for (const editor of allEditors(env, state)) {
    const launch = resolveEditor(env, editor)
    if (launch === '') continue
    const key = String(editor.name).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    found.push({
      id: editor.id,
      name: editor.name,
      launch,
      executable: resolveLaunchExecutable(env, launch),
    })
  }
  return found
}

/** Добавить редактор, выбранный человеком в диалоге. */
export function addCustomEditor(state, option) {
  const id = typeof option.id === 'string' && option.id !== '' ? option.id : 'custom-' + state.custom.length
  const editor = {
    id,
    name: typeof option.name === 'string' && option.name !== '' ? option.name : id,
    command: option.command,
    exe: option.command,
    paths: [option.command],
    path: option.command,
  }
  state.custom.push(editor)
  state.lastEditorId = id
  return editor
}

/** Запустить редактор для файла; `requestedId` — выбор человека или `auto`. */
export async function openInEditor(env, state, filePath, requestedId) {
  const all = allEditors(env, state)
  const wanted = typeof requestedId === 'string' ? requestedId.trim() : ''
  let candidates
  if (wanted !== '' && wanted !== 'auto') {
    candidates = all.filter((editor) => editor.id === wanted)
    if (candidates.length === 0) {
      return { ok: false, message: 'неизвестный редактор: ' + wanted }
    }
  } else if (state.lastEditorId !== '') {
    const last = all.filter((editor) => editor.id === state.lastEditorId)
    candidates = last.length === 0 ? all : last
  } else {
    candidates = all
  }
  let lastError = ''
  for (const editor of candidates) {
    const launch = resolveEditor(env, editor)
    if (launch === '') continue
    const launched = await launchEditor(env, launch, filePath)
    if (launched.ok) {
      state.lastEditorId = editor.id
      return { ok: true, id: editor.id, name: editor.name }
    }
    lastError = launched.message ?? ''
  }
  return { ok: false, message: 'не удалось запустить редактор' + (lastError === '' ? '' : ': ' + lastError) }
}

/** Запустить конкретный путь редактора: `.app`, `.exe`, `.cmd`, POSIX-бинарь. */
export async function launchEditor(env, launch, filePath) {
  if (env.platform === DARWIN && /\.app$/i.test(launch)) {
    const opened = await openWithApplication(env, launch, filePath)
    return opened.ok ? { ok: true } : { ok: false, message: opened.message }
  }
  if (env.platform === WIN) {
    const executable = resolveLaunchExecutable(env, launch)
    if (executable !== '') {
      const launched = await launchDetached(env, executable, [filePath])
      return launched.ok ? { ok: true } : { ok: false, message: 'не удалось запустить ' + executable }
    }
    if (/\.(cmd|bat)$/i.test(launch)) {
      const launched = await launchDetached(env, comspec(env), ['/c', launch, filePath])
      return launched.ok ? { ok: true } : { ok: false, message: 'не удалось запустить ' + launch }
    }
    const launched = await launchDetached(env, launch, [filePath])
    return launched.ok ? { ok: true } : { ok: false, message: 'не удалось запустить ' + launch }
  }
  const launched = await launchDetached(env, launch, [filePath])
  return launched.ok ? { ok: true } : { ok: false, message: 'не удалось запустить ' + launch }
}
