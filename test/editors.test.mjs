/**
 * Редакторы `lib/editors.mjs`: поиск в PATH/стандартных местах, список,
 * запуск. darwin/linux проверяются на Windows подменой `exists`/`spawn`,
 * Windows-ветки — на настоящей платформе с заглушкой процесса.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import {
  addCustomEditor,
  allEditors,
  createEditorState,
  customEditors,
  detectEditors,
  editorCommand,
  editorPaths,
  launchEditor,
  openInEditor,
  resolveEditor,
  resolveLaunchExecutable,
  scanEditorFolders,
} from '../lib/editors.mjs'
import { createTestEnv, dirent } from './support/fake-host.mjs'

function editorById(env, state, id) {
  return allEditors(env, state).find((editor) => editor.id === id)
}

test('editorCommand: переопределение по платформе (Windows idea64, macOS idea)', () => {
  const win = createTestEnv('win32').env
  const darwin = createTestEnv('darwin', { home: '/Users/mac' }).env
  const idea = { id: 'idea', command: 'idea', commands: { win32: 'idea64' }, paths: {} }
  assert.equal(editorCommand(win, idea), 'idea64')
  assert.equal(editorCommand(darwin, idea), 'idea')
})

test('editorPaths: macOS разворачивает ~/Applications', () => {
  const { env } = createTestEnv('darwin', { home: '/Users/mac' })
  const editor = {
    id: 'x',
    command: '',
    paths: { darwin: ['/Applications/X.app/Contents/Resources/app/bin/x', '~/Applications/X.app/bin/x'] },
  }
  assert.deepEqual(editorPaths(env, editor), [
    '/Applications/X.app/Contents/Resources/app/bin/x',
    '/Users/mac/Applications/X.app/bin/x',
  ])
})

test('editorPaths: Windows разворачивает %LOCALAPPDATA% и %PROGRAMFILES%', () => {
  const { env } = createTestEnv('win32', {
    vars: { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files' },
  })
  const editor = {
    id: 'x',
    command: '',
    paths: { win32: ['%LOCALAPPDATA%/Programs/X/X.exe', '%PROGRAMFILES%/X/X.exe'] },
  }
  assert.deepEqual(editorPaths(env, editor), [
    'C:\\Users\\t\\AppData\\Local/Programs/X/X.exe',
    'C:\\Program Files/X/X.exe',
  ])
})

test('resolveEditor darwin: находит code в PATH', () => {
  const host = createTestEnv('darwin', {
    home: '/Users/mac',
    vars: { PATH: '/opt/homebrew/bin:/usr/bin' },
    executables: ['/opt/homebrew/bin/code'],
  })
  const state = createEditorState()
  const vscode = editorById(host.env, state, 'vscode')
  assert.equal(resolveEditor(host.env, vscode), '/opt/homebrew/bin/code')
})

test('resolveEditor darwin: fallback на путь внутри .app', () => {
  const appPath = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
  const host = createTestEnv('darwin', { home: '/Users/mac', files: [appPath] })
  const state = createEditorState()
  const vscode = editorById(host.env, state, 'vscode')
  assert.equal(resolveEditor(host.env, vscode), appPath)
})

test('resolveEditor linux: находит code в /usr/bin', () => {
  const host = createTestEnv('linux', {
    home: '/home/u',
    executables: ['/usr/bin/code'],
  })
  const state = createEditorState()
  const vscode = editorById(host.env, state, 'vscode')
  assert.equal(resolveEditor(host.env, vscode), '/usr/bin/code')
})

test('resolveEditor win32: находит Code.exe по прямому пути установки', () => {
  const host = createTestEnv('win32', {
    vars: { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' },
    files: ['C:\\Users\\t\\AppData\\Local/Programs/Microsoft VS Code/Code.exe'],
  })
  const state = createEditorState()
  const vscode = editorById(host.env, state, 'vscode')
  assert.equal(resolveEditor(host.env, vscode), 'C:\\Users\\t\\AppData\\Local/Programs/Microsoft VS Code/Code.exe')
})

test('detectEditors darwin: code из PATH и Cursor из .app, без дублей', () => {
  const cursor = '/Applications/Cursor.app/Contents/Resources/app/bin/cursor'
  const host = createTestEnv('darwin', {
    home: '/Users/mac',
    vars: { PATH: '/usr/local/bin:/usr/bin' },
    files: [cursor],
    executables: ['/usr/local/bin/code'],
  })
  const state = createEditorState()
  const found = detectEditors(host.env, state)
  const ids = found.map((editor) => editor.id)
  assert.ok(ids.includes('vscode'))
  assert.ok(ids.includes('cursor'))
  assert.equal(new Set(found.map((editor) => editor.name.toLowerCase())).size, found.length, 'имена не дублируются')
})

test('detectEditors linux: vscode и vim из PATH', () => {
  const host = createTestEnv('linux', {
    home: '/home/u',
    vars: { PATH: '/usr/bin:/bin' },
    executables: ['/usr/bin/code', '/usr/bin/vim'],
  })
  const found = detectEditors(host.env, createEditorState())
  assert.deepEqual(found.map((editor) => editor.id), ['vscode', 'vim'])
})

test('detectEditors win32: Блокнот из PATH и Visual Studio Code', () => {
  const host = createTestEnv('win32', {
    vars: {
      PATH: 'C:\\Windows\\System32;C:\\Users\\t\\AppData\\Local\\Programs\\Microsoft VS Code\\bin',
      PATHEXT: '.EXE;.CMD',
      LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local',
    },
    files: ['C:\\Users\\t\\AppData\\Local/Programs/Microsoft VS Code/Code.exe'],
    executables: ['C:\\Windows\\System32\\notepad.exe', 'C:\\Users\\t\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd'],
  })
  const found = detectEditors(host.env, createEditorState())
  const ids = found.map((editor) => editor.id)
  assert.ok(ids.includes('notepad'))
  assert.ok(ids.includes('vscode'))
})

test('allEditors: платформенный фильтр (Блокнот только Windows, TextEdit только macOS)', () => {
  const darwin = createTestEnv('darwin', { home: '/Users/mac' })
  const darwinIds = allEditors(darwin.env, createEditorState()).map((editor) => editor.id)
  assert.equal(darwinIds.includes('notepad'), false)
  assert.equal(darwinIds.includes('textedit'), true)
  assert.equal(darwinIds.includes('notepadpp'), false)

  const win = createTestEnv('win32')
  const winIds = allEditors(win.env, createEditorState()).map((editor) => editor.id)
  assert.equal(winIds.includes('notepad'), true)
  assert.equal(winIds.includes('textedit'), false)
})

test('resolveLaunchExecutable win32: .cmd-обёртка → настоящий Code.exe рядом', () => {
  const binDir = 'C:\\Users\\t\\AppData\\Local\\Programs\\Microsoft VS Code\\bin'
  const rootDir = 'C:\\Users\\t\\AppData\\Local\\Programs\\Microsoft VS Code'
  const host = createTestEnv('win32', {
    directories: {
      [binDir]: [dirent('code', 'file'), dirent('code.cmd', 'file')],
      [rootDir]: [dirent('Code.exe', 'file')],
    },
  })
  assert.equal(resolveLaunchExecutable(host.env, path.win32.join(binDir, 'code.cmd')), path.win32.join(rootDir, 'Code.exe'))
})

test('resolveLaunchExecutable: macOS/Linux не ищут .exe', () => {
  const darwin = createTestEnv('darwin', { home: '/Users/mac' }).env
  assert.equal(resolveLaunchExecutable(darwin, '/usr/local/bin/code'), '')
})

test('customEditors: читает editors.json, отбрасывает мусор', () => {
  const file = '/Users/mac/.dsh/dsh-cards/editors.json'
  const host = createTestEnv('darwin', {
    home: '/Users/mac',
    files: [file],
    fileContents: {
      [file]: JSON.stringify({
        editors: [
          { id: 'mine', name: 'Мой редактор', command: '/usr/local/bin/myed', paths: ['/usr/local/bin/myed'] },
          { name: 'Без команды' },
          { command: 42 },
        ],
      }),
    },
  })
  const list = customEditors(host.env)
  assert.equal(list.length, 1)
  assert.equal(list[0].id, 'mine')
  assert.equal(list[0].name, 'Мой редактор')
})

test('addCustomEditor: добавляет и запоминает последний выбор', () => {
  const host = createTestEnv('darwin', {
    home: '/Users/mac',
    executables: ['/Applications/MyEditor.app'],
  })
  const state = createEditorState()
  const editor = addCustomEditor(state, { name: 'MyEditor', command: '/Applications/MyEditor.app' })
  assert.equal(state.lastEditorId, editor.id)
  const found = detectEditors(host.env, state).find((item) => item.id === editor.id)
  assert.ok(found, 'свой редактор виден в списке')
  assert.equal(found.name, 'MyEditor')
})

test('openInEditor darwin: запускает code и запоминает выбор', async () => {
  const host = createTestEnv('darwin', {
    home: '/Users/mac',
    vars: { PATH: '/usr/local/bin:/usr/bin' },
    executables: ['/usr/local/bin/code'],
    handler: () => ({}),
  })
  const state = createEditorState()
  const result = await openInEditor(host.env, state, '/Users/mac/файл.txt', 'auto')
  assert.equal(result.ok, true)
  assert.equal(result.id, 'vscode')
  assert.equal(state.lastEditorId, 'vscode')
  assert.equal(host.calls[0].command, '/usr/local/bin/code')
  assert.deepEqual(host.calls[0].args, ['/Users/mac/файл.txt'])
  assert.equal(host.calls[0].options.detached, true)
})

test('openInEditor: неизвестный id — понятная ошибка без запуска', async () => {
  const host = createTestEnv('darwin', { home: '/Users/mac' })
  const result = await openInEditor(host.env, createEditorState(), '/Users/mac/f.txt', 'nope')
  assert.equal(result.ok, false)
  assert.match(result.message, /неизвестный редактор: nope/)
  assert.equal(host.calls.length, 0)
})

test('openInEditor darwin: .app-редактор открывается через open -a', async () => {
  const app = '/Applications/MyEditor.app'
  const host = createTestEnv('darwin', { home: '/Users/mac', files: [app] })
  const state = createEditorState()
  const editor = addCustomEditor(state, { name: 'MyEditor', command: app })
  const result = await openInEditor(host.env, state, '/Users/mac/f.txt', editor.id)
  assert.equal(result.ok, true)
  assert.equal(host.calls[0].command, 'open')
  assert.deepEqual(host.calls[0].args, ['-a', app, '/Users/mac/f.txt'])
})

test('openInEditor win32: .exe запускается напрямую, без cmd', async () => {
  const exe = 'C:\\Apps\\Code.exe'
  const host = createTestEnv('win32', { files: [exe] })
  const state = createEditorState()
  const editor = addCustomEditor(state, { name: 'Code', command: exe })
  const result = await openInEditor(host.env, state, 'C:\\file.txt', editor.id)
  assert.equal(result.ok, true)
  assert.equal(host.calls[0].command, exe)
  assert.deepEqual(host.calls[0].args, ['C:\\file.txt'])
})

test('openInEditor win32: .cmd без .exe рядом — через ComSpec', async () => {
  const cmd = 'C:\\Tools\\editor.cmd'
  const host = createTestEnv('win32', {
    files: [cmd],
    vars: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    directories: { 'C:\\Tools': [dirent('editor.cmd', 'file')], 'C:\\': [dirent('Tools', 'directory')] },
  })
  const state = createEditorState()
  const editor = addCustomEditor(state, { name: 'Editor', command: cmd })
  const result = await openInEditor(host.env, state, 'C:\\file.txt', editor.id)
  assert.equal(result.ok, true)
  assert.equal(host.calls[0].command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(host.calls[0].args, ['/c', cmd, 'C:\\file.txt'])
})

test('launchEditor linux: бинарь получает файл аргументом', async () => {
  const host = createTestEnv('linux', { home: '/home/u' })
  const result = await launchEditor(host.env, '/usr/bin/code', '/home/u/f.txt')
  assert.equal(result.ok, true)
  assert.deepEqual(host.calls[0].args, ['/home/u/f.txt'])
})

test('scanEditorFolders: Windows сканирует Program Files, macOS — нет', () => {
  const root = 'C:\\Program Files'
  const host = createTestEnv('win32', {
    vars: { PROGRAMFILES: root },
    directories: {
      [root]: [dirent('Microsoft VS Code', 'directory'), dirent('Notepad++', 'directory')],
      [path.win32.join(root, 'Microsoft VS Code')]: [dirent('Code.exe', 'file')],
      [path.win32.join(root, 'Notepad++')]: [dirent('notepad++.exe', 'file')],
    },
  })
  const scanned = scanEditorFolders(host.env)
  assert.deepEqual(scanned.map((editor) => editor.name), ['VS Code', 'Notepad++'])

  const darwin = createTestEnv('darwin', { home: '/Users/mac' })
  assert.deepEqual(scanEditorFolders(darwin.env), [])
})
