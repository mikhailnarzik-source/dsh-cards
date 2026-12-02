/**
 * Маршрут действий `dsh-cards` на darwin/linux/win32 с подменённым
 * платформенным окружением.
 *
 * Проверяется вся цепочка «target из карточки → разрешённый путь → команда
 * платформы → ответ». Реальные программы не запускаются: `spawn` — заглушка,
 * поэтому тесты безопасны на Windows и не открывают окна.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'

import { apply } from '../index.js'
import { createSpawnRecorder } from './support/fake-host.mjs'

/** Поднять host-часть с платформенными зависимостями и вернуть маршрут. */
function bootHost(options = {}) {
  const platform = options.platform ?? 'darwin'
  const routes = []
  const workspace = options.workspace ?? (platform === 'win32' ? 'C:\\work' : '/Users/mac/ws')
  const registry = { list: () => [{ workspaceId: 'w', path: workspace }] }
  const ctx = {
    effect(callback) { return callback() },
    connection: { fetch: { register(route) { routes.push(route) } } },
    get(name) { return name === 'workspaceRegistry' ? registry : undefined },
  }
  const exists = options.exists ?? (() => false)
  const recorder = createSpawnRecorder(options.handler)
  apply(ctx, {
    platform,
    env: options.vars ?? {},
    home: options.home ?? (platform === 'win32' ? 'C:\\Users\\t' : '/Users/mac'),
    cwd: options.cwd ?? (platform === 'win32' ? 'C:\\work' : '/Users/mac'),
    spawn: recorder.spawn,
    exists,
    readdir: options.readdir ?? (() => []),
    readFile: options.readFile ?? (() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }),
    copyFile: options.copyFile ?? (() => {}),
    realpath: (value) => value,
  })
  assert.equal(routes.length, 1, 'маршрут действий зарегистрирован')
  return { route: routes[0], calls: recorder.calls, workspace }
}

async function call(route, body) {
  const response = await route.fetch({ json: async () => body })
  return response.json()
}

const existsIn = (paths) => (value) => paths.includes(value)

/* ------------------------------------------------------------------ */
/* macOS                                                               */
/* ------------------------------------------------------------------ */

test('darwin open-folder: open <каталог>, shell не участвует', async () => {
  const workspace = '/Users/mac/ws'
  const host = bootHost({ platform: 'darwin', workspace, exists: existsIn([workspace]) })
  const answer = await call(host.route, { kind: 'open-folder', target: workspace })
  assert.equal(answer.ok, true)
  assert.equal(answer.message, 'открываю: ' + workspace)
  assert.equal(host.calls.length, 1)
  assert.equal(host.calls[0].command, 'open')
  assert.deepEqual(host.calls[0].args, [workspace])
  assert.equal(host.calls[0].options.shell, false)
})

test('darwin reveal-file: open -R <файл>', async () => {
  const file = '/Users/mac/ws/файл с пробелом.md'
  const host = bootHost({ platform: 'darwin', exists: existsIn([file]) })
  const answer = await call(host.route, { kind: 'reveal-file', target: file })
  assert.equal(answer.ok, true)
  assert.deepEqual(host.calls[0].args, ['-R', file])
})

test('darwin open-file: путь с кириллицей — один аргумент open', async () => {
  const file = '/Users/mac/ws/Мои документы/отчёт 2026.md'
  const host = bootHost({ platform: 'darwin', exists: existsIn([file]) })
  const answer = await call(host.route, { kind: 'open-file', target: file })
  assert.equal(answer.ok, true)
  assert.equal(answer.message, 'открываю файл')
  assert.equal(host.calls[0].command, 'open')
  assert.deepEqual(host.calls[0].args, [file])
  assert.equal(host.calls[0].args.length, 1)
})

test('darwin open-url: open <url> с параметрами', async () => {
  const host = bootHost({ platform: 'darwin' })
  const url = 'https://example.com/repo?tab=readme&x=1'
  const answer = await call(host.route, { kind: 'open-url', target: url })
  assert.equal(answer.ok, true)
  assert.equal(host.calls[0].command, 'open')
  assert.deepEqual(host.calls[0].args, [url])
})

test('darwin open-url: file:// и javascript: отклоняются', async () => {
  const host = bootHost({ platform: 'darwin' })
  for (const target of ['file:///etc/passwd', 'javascript:alert(1)', 'https://example.com/"x']) {
    const answer = await call(host.route, { kind: 'open-url', target })
    assert.equal(answer.ok, false)
    assert.match(answer.message, /http/)
  }
  assert.equal(host.calls.length, 0)
})

test('darwin open-file: open не сработал — fallback в редактор', async () => {
  const file = '/Users/mac/ws/файл.md'
  const code = '/usr/local/bin/code'
  const host = bootHost({
    platform: 'darwin',
    vars: { PATH: '/usr/local/bin:/usr/bin', HOME: '/Users/mac' },
    exists: existsIn([file, code]),
    handler: (command) => (command === 'open'
      ? { code: 1, stderr: 'Unable to find application for file.md\n' }
      : {}),
  })
  const answer = await call(host.route, { kind: 'open-file', target: file })
  assert.equal(answer.ok, true)
  assert.match(answer.message, /открыто в VS Code/)
  assert.equal(host.calls[0].command, 'open')
  assert.equal(host.calls[1].command, code)
  assert.deepEqual(host.calls[1].args, [file])
})

test('darwin open-folder: команды open нет — понятная ошибка', async () => {
  const workspace = '/Users/mac/ws'
  const host = bootHost({
    platform: 'darwin',
    workspace,
    exists: existsIn([workspace]),
    handler: () => ({ error: 'ENOENT' }),
  })
  const answer = await call(host.route, { kind: 'open-folder', target: workspace })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /системная команда «open»/)
})

test('darwin save-as: osascript выбирает путь, файл копируется', async () => {
  const source = '/Users/mac/ws/отчёт.md'
  const target = '/Users/mac/Desktop/копия отчёта.md'
  const copied = []
  const host = bootHost({
    platform: 'darwin',
    exists: existsIn([source]),
    copyFile: (from, to) => { copied.push({ from, to }) },
    handler: () => ({ code: 0, stdout: target + '\n' }),
  })
  const answer = await call(host.route, { kind: 'save-as', target: source })
  assert.equal(answer.ok, true)
  assert.equal(answer.message, 'файл сохранён')
  assert.deepEqual(copied, [{ from: source, to: target }])
  assert.equal(host.calls[0].command, 'osascript')
})

test('darwin pick-editor: .app-пакет из osascript добавляется в редакторы', async () => {
  const app = '/Applications/Visual Studio Code.app'
  const host = bootHost({
    platform: 'darwin',
    exists: existsIn([app]),
    handler: () => ({ code: 0, stdout: app + '\n' }),
  })
  const picked = await call(host.route, { kind: 'pick-editor' })
  assert.equal(picked.ok, true)
  assert.equal(picked.editor.name, 'Visual Studio Code')
  assert.equal(picked.target, app)
  assert.equal(host.calls[0].command, 'osascript')

  const listed = await call(host.route, { kind: 'list-editors' })
  assert.equal(listed.ok, true)
  assert.ok(listed.editors.some((editor) => editor.id === picked.editor.id))
})

test('darwin dsh-plugin-add: находит CLI в /usr/local/bin и запускает без shell', async () => {
  const cli = '/usr/local/bin/dsh'
  const host = bootHost({
    platform: 'darwin',
    exists: existsIn([cli]),
    handler: () => ({ code: 0, stdout: 'added' }),
  })
  const answer = await call(host.route, { kind: 'dsh-plugin-add', target: 'github:mikhailnarzik-source/dsh-cards' })
  assert.equal(answer.ok, true)
  assert.equal(host.calls[0].command, cli)
  assert.deepEqual(host.calls[0].args, ['plugin', '--profile', 'desktop', 'add', 'github:mikhailnarzik-source/dsh-cards'])
  assert.equal(host.calls[0].options.shell, false)
})

test('darwin dsh-plugin-add: CLI не найден — подсказка macOS', async () => {
  const host = bootHost({ platform: 'darwin' })
  const answer = await call(host.route, { kind: 'dsh-plugin-add', target: 'github:mikhailnarzik-source/dsh-cards' })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /CLI DeepSeek Harness не найден/)
  assert.match(answer.message, /usr\/local\/bin/)
  assert.equal(host.calls.length, 0)
})

test('darwin copy-text: pbcopy получает текст через stdin', async () => {
  const host = bootHost({ platform: 'darwin', handler: () => ({ code: 0 }) })
  const answer = await call(host.route, { kind: 'copy-text', text: 'текст для буфера' })
  assert.equal(answer.ok, true)
  assert.equal(host.calls[0].command, 'pbcopy')
})

test('darwin: путь вне разрешённых каталогов отклоняется до команды', async () => {
  const host = bootHost({ platform: 'darwin' })
  const answer = await call(host.route, { kind: 'open-file', target: '/etc/passwd' })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /вне разрешённых каталогов/)
  assert.equal(host.calls.length, 0)
})

/* ------------------------------------------------------------------ */
/* Linux                                                               */
/* ------------------------------------------------------------------ */

test('linux save-as: понятный отказ, cmd/PowerShell не вызываются', async () => {
  const source = '/home/u/ws/файл.md'
  const host = bootHost({
    platform: 'linux',
    workspace: '/home/u/ws',
    home: '/home/u',
    cwd: '/home/u',
    exists: existsIn([source]),
    handler: () => { throw new Error('не должно запускаться') },
  })
  const answer = await call(host.route, { kind: 'save-as', target: source })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /недоступно на Linux/)
  assert.match(answer.message, /вручную/)
  assert.equal(host.calls.length, 0)
})

test('linux pick-editor: диалог недоступен — понятная ошибка', async () => {
  const host = bootHost({ platform: 'linux', workspace: '/home/u/ws', home: '/home/u', cwd: '/home/u' })
  const answer = await call(host.route, { kind: 'pick-editor' })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /недоступен на Linux/)
  assert.equal(host.calls.length, 0)
})

test('linux open-folder: xdg-open, а при отсутствии — подсказка xdg-utils', async () => {
  const workspace = '/home/u/ws'
  const host = bootHost({
    platform: 'linux',
    workspace,
    home: '/home/u',
    cwd: '/home/u',
    exists: existsIn([workspace]),
  })
  const opened = await call(host.route, { kind: 'open-folder', target: workspace })
  assert.equal(opened.ok, true)
  assert.equal(host.calls[0].command, 'xdg-open')
  assert.deepEqual(host.calls[0].args, [workspace])
})

test('linux open-folder без xdg-open: подсказка про xdg-utils', async () => {
  const workspace = '/home/u/ws'
  const host = bootHost({
    platform: 'linux',
    workspace,
    home: '/home/u',
    cwd: '/home/u',
    exists: existsIn([workspace]),
    handler: () => ({ error: 'ENOENT' }),
  })
  const answer = await call(host.route, { kind: 'open-folder', target: workspace })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /xdg-utils/)
})

/* ------------------------------------------------------------------ */
/* Windows: поведение не сломано                                       */
/* ------------------------------------------------------------------ */

test('win32 open-file с ассоциацией: assoc, затем Explorer', async () => {
  const file = 'C:\\work\\отчёт.md'
  const host = bootHost({
    platform: 'win32',
    workspace: 'C:\\work',
    home: 'C:\\Users\\t',
    cwd: 'C:\\work',
    vars: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    exists: existsIn([file]),
    handler: (command, args) => {
      if (command.toLowerCase().endsWith('cmd.exe') && Array.isArray(args) && args.includes('assoc')) {
        return { code: 0, stdout: '.md=txtfile\r\n' }
      }
      return { code: 1 }
    },
  })
  const answer = await call(host.route, { kind: 'open-file', target: file })
  assert.equal(answer.ok, true)
  assert.equal(answer.message, 'открываю файл')
  assert.equal(host.calls[0].command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(host.calls[0].args.slice(0, 3), ['/c', 'assoc', '.md'])
  assert.equal(host.calls[1].command, 'explorer.exe')
  assert.deepEqual(host.calls[1].args, ['file:///C:/work/отчёт.md'])
})

test('win32 dsh-plugin-add: .cmd-обёртка CLI запускается через ComSpec', async () => {
  const cli = 'C:\\Users\\t\\AppData\\Local\\Programs\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'
  const host = bootHost({
    platform: 'win32',
    workspace: 'C:\\work',
    home: 'C:\\Users\\t',
    cwd: 'C:\\work',
    vars: {
      LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    },
    exists: existsIn([cli]),
    handler: () => ({ code: 0, stdout: 'added' }),
  })
  const answer = await call(host.route, { kind: 'dsh-plugin-add', target: 'github:mikhailnarzik-source/dsh-cards' })
  assert.equal(answer.ok, true)
  assert.equal(host.calls[0].command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(host.calls[0].args, [
    '/c',
    cli,
    'plugin',
    '--profile',
    'desktop',
    'add',
    'github:mikhailnarzik-source/dsh-cards',
  ])
})

test('win32 open-folder: Explorer получает каталог', async () => {
  const folder = 'C:\\work'
  const host = bootHost({
    platform: 'win32',
    workspace: folder,
    home: 'C:\\Users\\t',
    cwd: folder,
    exists: existsIn([folder]),
    handler: () => ({ code: 1 }),
  })
  const answer = await call(host.route, { kind: 'open-folder', target: folder })
  assert.equal(answer.ok, true)
  assert.equal(host.calls[0].command, 'explorer.exe')
  assert.deepEqual(host.calls[0].args, ['file:///C:/work'])
})
