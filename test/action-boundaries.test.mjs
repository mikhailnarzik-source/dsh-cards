/**
 * Границы действий карточек на уровне маршрута `/api/dsh-cards/action`.
 *
 * Host-контекст подменяется: реестр рабочих пространств DSH — фейковый,
 * поэтому проверяется вся цепочка «target из карточки → разрешённый путь →
 * ответ действия». Запускаются только действия, которые отвергают путь до
 * побочных эффектов, — живой DSH и буфер обмена не трогаются.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { apply } from '../index.js'

/** Поднять host-часть плагина с фейковым контекстом и вернуть маршрут. */
function bootHost({ workspace, workspaces } = {}) {
  const routes = []
  const service = workspaces !== undefined
    ? { list: () => workspaces.map((item) => ({ workspaceId: 'w', path: item })) }
    : (typeof workspace === 'string' ? { list: () => [{ workspaceId: 'w', path: workspace }] } : undefined)
  const ctx = {
    effect(callback) { return callback() },
    connection: { fetch: { register(route) { routes.push(route) } } },
    get(name) { return name === 'workspaceRegistry' ? service : undefined },
  }
  apply(ctx)
  assert.equal(routes.length, 1, 'маршрут действий зарегистрирован')
  return routes[0]
}

/** Вызвать маршрут так, как это делает клиент. */
async function call(route, body) {
  const response = await route.fetch({ json: async () => body })
  return response.json()
}

/** Временный каталог, который тест убирает за собой. */
function makeTemp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-cards-action-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('git-push: путь снаружи рабочей папки даёт понятную ошибку', async (t) => {
  const workspace = makeTemp(t)
  const outside = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'git-push', target: path.join(outside, 'repo') })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /вне рабочей папки/)
})

test('run-tests: «..» в пути отклоняется до запуска', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, {
    kind: 'run-tests',
    target: [workspace, '..', 'project'].join(path.sep),
  })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /\.\./)
})

test('open-file: путь снаружи разрешённых каталогов отклоняется', async (t) => {
  const workspace = makeTemp(t)
  const outside = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'open-file', target: path.join(outside, 'README.md') })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /вне разрешённых каталогов/)
})

test('open-file: внутри рабочей папки, но файла нет — «файл не найден»', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const missing = path.join(workspace, 'no-such-file.txt')
  const answer = await call(route, { kind: 'open-file', target: missing })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /файл не найден/)
  assert.match(answer.message, /no-such-file\.txt/)
})

test('open-folder: внутри рабочей папки, но каталога нет — «каталог не найден»', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'open-folder', target: path.join(workspace, 'no-dir') })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /каталог не найден/)
})

test('git-pull: отсутствующий каталог внутри workspace — «каталог не найден»', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'git-pull', target: path.join(workspace, 'missing-repo') })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /каталог не найден/)
})

test('симлинк из workspace наружу не открывается', async (t) => {
  const workspace = makeTemp(t)
  const outsideDir = makeTemp(t)
  writeFileSync(path.join(outsideDir, 'secret.txt'), 'no')
  try {
    symlinkSync(outsideDir, path.join(workspace, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    t.skip('симлинки недоступны в этом окружении')
    return
  }
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'open-file', target: path.join(workspace, 'escape', 'secret.txt') })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /вне разрешённых каталогов/)
})

test('без реестра workspace берётся из текущего каталога', async () => {
  const route = bootHost({})
  const missing = path.join(process.cwd(), 'no-such-file-in-cwd.txt')
  const answer = await call(route, { kind: 'open-file', target: missing })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /файл не найден/)
})

test('DSH_WORKSPACES задаёт рабочую папку, когда реестр пуст', async (t) => {
  const workspace = makeTemp(t)
  const saved = process.env.DSH_WORKSPACES
  process.env.DSH_WORKSPACES = workspace
  t.after(() => {
    if (saved === undefined) delete process.env.DSH_WORKSPACES
    else process.env.DSH_WORKSPACES = saved
  })
  const route = bootHost({})
  const inside = await call(route, { kind: 'open-file', target: path.join(workspace, 'missing.txt') })
  assert.equal(inside.ok, false)
  assert.match(inside.message, /файл не найден/)
  const outside = await call(route, { kind: 'open-file', target: path.join(process.cwd(), 'no-such-file-in-cwd.txt') })
  assert.equal(outside.ok, false)
  assert.match(outside.message, /вне разрешённых каталогов/)
})

test('open-file без пути: «путь не указан»', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'open-file' })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /путь не указан/)
})

test('неизвестное действие по-прежнему отклоняется', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'rm-rf', target: workspace })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /неизвестное действие/)
})

test('copy-text с пустым текстом не трогает буфер обмена', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'copy-text', text: '' })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /нечего копировать/)
})

test('download-file не принимает не-http ссылку', async (t) => {
  const workspace = makeTemp(t)
  const route = bootHost({ workspace })
  const answer = await call(route, { kind: 'download-file', target: 'file:///etc/passwd' })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /http/)
})

test('open-file: абсолютный путь внутри второго workspace разрешён', async (t) => {
  const first = makeTemp(t)
  const second = makeTemp(t)
  const route = bootHost({ workspaces: [first, second] })
  const answer = await call(route, { kind: 'open-file', target: path.join(second, 'missing.txt') })
  assert.equal(answer.ok, false)
  assert.match(answer.message, /файл не найден/)
})
