/**
 * Границы безопасности действий карточек: динамические корни и проверка путей.
 *
 * Модуль платформенный, поэтому win32 проверяется на реальном временном
 * каталоге, а darwin/POSIX — с `path.posix` и подменённым `realpath`:
 * поведение macOS (регистр значим, NFC) проверяется без macOS.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { canonicalPath, isInside, resolveInRoots, securityRoots } from '../lib/paths.mjs'

const isWindows = process.platform === 'win32'

/** Временный каталог, который тест убирает за собой. */
function makeTemp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-cards-paths-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * POSIX-окружение с подменённым realpath: `null` в карте — «путь не существует»,
 * отсутствие ключа — «путь существует и остаётся собой».
 */
function posixOptions(platform = 'darwin', realpathMap = {}) {
  return {
    platform,
    pathApi: path.posix,
    realpath: (value) => {
      const mapped = realpathMap[value]
      if (mapped === null) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return mapped ?? value
    },
  }
}

test('temp workspace: файл внутри разрешён', (t) => {
  const root = makeTemp(t)
  const file = path.join(root, 'README.md')
  writeFileSync(file, 'ok')
  const result = resolveInRoots(file, [root])
  assert.equal(result.ok, true)
  assert.equal(result.path, file)
})

test('temp workspace: сам корень разрешён', (t) => {
  const root = makeTemp(t)
  assert.equal(resolveInRoots(root, [root]).ok, true)
})

test('temp workspace: путь снаружи отклоняется', (t) => {
  const root = makeTemp(t)
  const sibling = makeTemp(t)
  const outside = path.join(sibling, 'secret.txt')
  writeFileSync(outside, 'no')
  const result = resolveInRoots(outside, [root])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'outside')
  assert.match(result.target, /secret\.txt$/)
})

test('путь с «..» запрещён, даже если после resolve он внутри', (t) => {
  const root = makeTemp(t)
  const inner = [root, 'sub', '..', 'file.txt'].join(path.sep)
  const result = resolveInRoots(inner, [root])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'dotdot')
})

test('выход через «..» наружу запрещён', (t) => {
  const root = makeTemp(t)
  const escape = [root, '..', 'outside.txt'].join(path.sep)
  assert.equal(resolveInRoots(escape, [root]).code, 'dotdot')
})

test('пустой путь и не-строка дают понятный код', () => {
  assert.equal(resolveInRoots('', ['/ws']).code, 'empty')
  assert.equal(resolveInRoots('   ', ['/ws']).code, 'empty')
  assert.equal(resolveInRoots(undefined, ['/ws']).code, 'empty')
  assert.equal(resolveInRoots(42, ['/ws']).code, 'empty')
})

test('путь с нулевым байтом отклоняется', () => {
  assert.equal(resolveInRoots('/ws/a\u0000b', ['/ws']).code, 'invalid')
})

test('нет корней — отдельный код для понятной ошибки', () => {
  assert.equal(resolveInRoots('/anything', []).code, 'no-roots')
})

test('несуществующий путь внутри корня проходит границу (ошибку даст действие)', (t) => {
  const root = makeTemp(t)
  const missing = path.join(root, 'no-such-file.txt')
  const result = resolveInRoots(missing, [root])
  assert.equal(result.ok, true)
})

test('симлинк наружу не даёт выйти за границу', (t) => {
  const root = makeTemp(t)
  const outsideDir = makeTemp(t)
  writeFileSync(path.join(outsideDir, 'secret.txt'), 'no')
  try {
    symlinkSync(outsideDir, path.join(root, 'link'), isWindows ? 'junction' : 'dir')
  } catch {
    t.skip('симлинки недоступны в этом окружении')
    return
  }
  const result = resolveInRoots(path.join(root, 'link', 'secret.txt'), [root])
  assert.equal(result.ok, false)
  assert.equal(result.code, 'outside')
})

test('Windows: сравнение без учёта регистра', (t) => {
  if (!isWindows) {
    t.skip('проверка win32 на Windows')
    return
  }
  const root = makeTemp(t)
  const upper = path.join(root, 'SUB', 'FILE.TXT')
  assert.equal(resolveInRoots(upper, [root]).ok, true)
})

test('macOS: регистр значим', () => {
  const options = posixOptions('darwin')
  const result = resolveInRoots('/Users/u/Dev/file.txt', ['/Users/u/dev'], options)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'outside')
})

test('macOS: имя в NFD внутри NFC-корня разрешено', () => {
  const root = '/Users/u/ws/Caf\u00e9'
  const nfd = '/Users/u/ws/Cafe\u0301/file.txt'
  const result = resolveInRoots(nfd, [root], posixOptions('darwin'))
  assert.equal(result.ok, true)
})

test('macOS: NFD-корень и NFC-путь сравниваются одинаково', () => {
  const nfdRoot = '/Users/u/ws/Cafe\u0301'
  const nfcTarget = '/Users/u/ws/Caf\u00e9/file.txt'
  assert.equal(isInside(nfdRoot, nfcTarget, posixOptions('darwin')), true)
})

test('macOS: выход по симлинку отклоняется (подменённый realpath)', () => {
  const options = posixOptions('darwin', {
    '/Users/u/ws/link': '/private/elsewhere',
    '/Users/u/ws/link/secret.txt': null,
  })
  assert.equal(isInside('/Users/u/ws', '/Users/u/ws/link/secret.txt', options), false)
})

test('canonicalPath разворачивает существующую часть и приставляет остаток', () => {
  const options = posixOptions('darwin', {
    '/Users/u/ws/link': '/private/elsewhere',
    '/Users/u/ws/link/new-file.txt': null,
  })
  assert.equal(
    canonicalPath('/Users/u/ws/link/new-file.txt', options),
    '/private/elsewhere/new-file.txt',
  )
})

test('POSIX: соседняя папка с общим префиксом не считается внутренней', () => {
  assert.equal(isInside('/ws', '/ws2/file', posixOptions('linux')), false)
  assert.equal(isInside('/ws', '/ws/file', posixOptions('linux')), true)
  assert.equal(isInside('/ws', '/ws/sub/../file', posixOptions('linux')), true)
})

test('securityRoots: рабочие папки берутся из реестра DSH', () => {
  const roots = securityRoots({
    registry: [{ path: 'C:\\work' }],
    env: {},
    cwd: 'C:\\fallback',
    home: 'C:\\Users\\u',
    platform: 'win32',
    pathApi: path.win32,
    realpath: (value) => value,
  })
  assert.deepEqual(roots.workspaces, ['C:\\work'])
  assert.equal(roots.open.includes('C:\\work'), true)
})

test('securityRoots: DSH_WORKSPACES с разделителем платформы', () => {
  const win = securityRoots({
    registry: [],
    env: { DSH_WORKSPACES: 'C:\\a;C:\\b' },
    cwd: 'C:\\fallback',
    home: 'C:\\Users\\u',
    platform: 'win32',
    pathApi: path.win32,
    realpath: (value) => value,
  })
  assert.deepEqual(win.workspaces, ['C:\\a', 'C:\\b'])

  const mac = securityRoots({
    registry: [],
    env: { DSH_WORKSPACES: '/a:/b' },
    cwd: '/fallback',
    home: '/Users/u',
    platform: 'darwin',
    pathApi: path.posix,
    realpath: (value) => value,
  })
  assert.deepEqual(mac.workspaces, ['/a', '/b'])
})

test('securityRoots: без реестра и env работает от текущего каталога', () => {
  const roots = securityRoots({
    registry: [],
    env: {},
    cwd: 'C:\\from-cwd',
    home: 'C:\\Users\\u',
    platform: 'win32',
    pathApi: path.win32,
    realpath: (value) => value,
  })
  assert.deepEqual(roots.workspaces, ['C:\\from-cwd'])
})

test('securityRoots: каталоги просмотра — DSH_HOME и личные папки от homedir', () => {
  const roots = securityRoots({
    registry: [{ path: '/Users/u/work' }],
    env: {},
    cwd: '/x',
    home: '/Users/u',
    platform: 'darwin',
    pathApi: path.posix,
    realpath: (value) => value,
  })
  assert.deepEqual(roots.open, [
    '/Users/u/work',
    '/Users/u/.dsh',
    '/Users/u/Documents',
    '/Users/u/Desktop',
    '/Users/u/Downloads',
  ])
})

test('securityRoots: DSH_HOME из окружения имеет приоритет', () => {
  const roots = securityRoots({
    registry: [{ path: '/Users/u/work' }],
    env: { DSH_HOME: '/custom/dsh-home' },
    cwd: '/x',
    home: '/Users/u',
    platform: 'darwin',
    pathApi: path.posix,
    realpath: (value) => value,
  })
  assert.equal(roots.open.includes('/custom/dsh-home'), true)
  assert.equal(roots.open.includes('/Users/u/.dsh'), false)
})

test('securityRoots: корни не дублируются', () => {
  const roots = securityRoots({
    registry: [{ path: '/Users/u/work' }, { path: '/Users/u/work' }],
    env: { DSH_WORKSPACES: '/Users/u/work' },
    cwd: '/x',
    home: '/Users/u',
    platform: 'darwin',
    pathApi: path.posix,
    realpath: (value) => value,
  })
  assert.equal(roots.workspaces.length, 1)
})

test('securityRoots: пустой homedir не ломает корни', () => {
  const roots = securityRoots({
    registry: [{ path: '/ws' }],
    env: {},
    cwd: '/ws',
    home: '',
    platform: 'darwin',
    pathApi: path.posix,
    realpath: (value) => value,
  })
  assert.deepEqual(roots.open, ['/ws'])
})

test('ошибка «путь вне» содержит исходный путь', () => {
  const result = resolveInRoots('/etc/passwd', ['/ws'])
  assert.equal(result.target, '/etc/passwd')
})
