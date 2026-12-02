/**
 * Host-часть `dsh-cards`.
 *
 * Карточки в ответах — это markdown, но им нужны действия: «Запушить»,
 * «Скачать изменения» и тому подобное. Клиент не может запускать команды,
 * поэтому действия выполняет host по белому списку.
 *
 * Безопасность: выполняются только известные виды действий и только внутри
 * разрешённой рабочей папки проекта. Произвольные команды запрещены.
 *
 * Команды платформенные (`lib/platform.mjs`): Windows — Explorer/PowerShell,
 * macOS — `open`/`osascript`, Linux — `xdg-open`; запуск через `spawn` с
 * массивом аргументов и `shell: false`. Редакторы и поиск программ —
 * `lib/editors.mjs`.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolveInRoots, securityRoots } from './lib/paths.mjs'
import {
  applicationAvailable,
  appsForFile,
  chooseApplication,
  cliNotFoundMessage,
  copyToClipboard,
  createHostEnv,
  defaultAppFor,
  extractIcon,
  findCli,
  hasFileAssociation,
  isSafeHttpUrl,
  openPath,
  openUrl,
  openWithApplication,
  revealPath,
  runCapture,
  saveFileDialog,
} from './lib/platform.mjs'
import {
  addCustomEditor,
  createEditorState,
  detectEditors,
  openInEditor,
} from './lib/editors.mjs'

export const name = 'dsh-cards'
export const inject = ['connection']

const ACTION_PATH = '/api/dsh-cards/action'

/** Корни, внутри которых разрешено работать, вычисляются на месте:
 * реестр рабочих пространств DSH, `DSH_WORKSPACES`, текущий каталог,
 * `DSH_HOME`/`~/.dsh` и личные папки от homedir. Личных путей в коде нет. */
function optionalService(ctx, serviceName) {
  try {
    const found = typeof ctx?.get === 'function' ? ctx.get(serviceName) : undefined
    if (found !== undefined && found !== null) return found
  } catch {
    // сервис недоступен — работаем без него
  }
  return ctx?.[serviceName]
}

/** Реестр рабочих пространств DSH: список путей (строки или объекты). */
function registryPaths(ctx) {
  try {
    const service = optionalService(ctx, 'workspaceRegistry')
    const list = typeof service?.list === 'function' ? service.list() : []
    return Array.isArray(list)
      ? list.map((item) => item?.path).filter((value) => typeof value === 'string')
      : []
  } catch {
    return []
  }
}

/** Понятный текст отказа по коду проверки пути. */
function denied(base, scope) {
  if (base.code === 'no-roots') return 'не удалось определить рабочую папку DSH: откройте проект в DSH или задайте DSH_WORKSPACES'
  if (base.code === 'empty') return 'путь не указан'
  if (base.code === 'invalid') return 'путь содержит недопустимый символ'
  if (base.code === 'dotdot') return 'путь не должен содержать «..»: ' + base.target
  return scope === 'workspace'
    ? 'путь вне рабочей папки: ' + base.target
    : 'путь вне разрешённых каталогов: ' + base.target
}

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * Поднять host-часть. `options` — платформенное окружение (`platform`, `env`,
 * `spawn`, `exists`, `home`, …) для тестов darwin/linux/win32 без macOS.
 */
export function apply(ctx, options = {}) {
  const env = createHostEnv(options)
  /** Последний выбранный редактор живёт только в памяти host-процесса. */
  const editorState = createEditorState()

  /** Корни безопасности для текущего host-контекста. */
  const rootsFor = () => securityRoots({
    registry: registryPaths(ctx),
    env: env.env,
    cwd: env.cwd,
    home: env.home,
    platform: env.platform,
    pathApi: env.pathApi,
    realpath: env.realpath,
  })

  /** Выполнить программу в каталоге (или без него) без оболочки. */
  const run = async (cwd, program, args, timeoutMs = 60_000) => {
    const result = await runCapture(env, program, args, { cwd, timeoutMs })
    const output = `${String(result.stdout ?? '')}${String(result.stderr ?? '')}`.trim()
    return { ok: result.ok, output, timedOut: result.timedOut === true }
  }

  /** Открыть файл программой по умолчанию, а если нельзя — в редакторе. */
  const openFileAuto = async (filePath) => {
    const platform = env.platform
    if (platform === 'win32') {
      const associated = await hasFileAssociation(env, filePath)
      if (associated) {
        const opened = await openPath(env, filePath)
        if (opened.ok) return { ok: true, message: 'открываю файл', target: filePath }
      }
      const editor = await openInEditor(env, editorState, filePath, editorState.lastEditorId)
      if (editor.ok) return { ok: true, message: 'нет ассоциации, открыто в ' + editor.name, target: filePath }
      return { ok: false, message: 'нет программы для этого типа файла: выберите редактор в карточке' }
    }
    const opened = await openPath(env, filePath)
    if (opened.ok) return { ok: true, message: 'открываю файл', target: filePath }
    const editor = await openInEditor(env, editorState, filePath, editorState.lastEditorId)
    if (editor.ok) return { ok: true, message: 'открыто в ' + editor.name, target: filePath }
    return { ok: false, message: opened.message ?? 'не удалось открыть файл' }
  }

  try {
    ctx.effect(() => {
      ctx.connection.fetch.register({
        path: ACTION_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body = {}
          try {
            body = await request.json()
          } catch {
            body = {}
          }
          const kind = typeof body?.kind === 'string' ? body.kind : ''
          let rootsCache
          /** Корни вычисляются один раз на запрос: реестр можно менять на лету. */
          const roots = () => rootsCache ?? (rootsCache = rootsFor())
          const pathOptions = { platform: env.platform, pathApi: env.pathApi, realpath: env.realpath }
          /** Разрешённый путь внутри рабочей папки DSH или отказ с текстом. */
          const workspaceTarget = () => {
            const result = resolveInRoots(body?.target, roots().workspaces, pathOptions)
            return result.ok ? result : { ok: false, message: denied(result, 'workspace') }
          }
          /** Разрешённый путь для просмотра/открытия или отказ с текстом. */
          const openTarget = () => {
            const result = resolveInRoots(body?.target, roots().open, pathOptions)
            return result.ok ? result : { ok: false, message: denied(result, 'open') }
          }

          if (kind === 'git-push' || kind === 'git-pull') {
            const allowed = workspaceTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'каталог не найден: ' + allowed.path })
            const args = kind === 'git-push' ? ['push', 'origin', 'HEAD:main'] : ['pull', '--rebase', 'origin', 'main']
            const result = await run(allowed.path, 'git', args)
            return json({
              ok: result.ok,
              message: result.ok
                ? kind === 'git-push' ? 'отправлено' : 'получено'
                : 'git ответил ошибкой',
              output: result.output.slice(-1200),
              target: allowed.path,
            })
          }

          if (kind === 'run-tests') {
            const allowed = workspaceTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'каталог не найден: ' + allowed.path })
            const result = await run(allowed.path, process.execPath, ['--test'], 180_000)
            return json({
              ok: result.ok,
              message: result.ok ? 'тесты прошли' : 'тесты нашли ошибки',
              output: result.output.slice(-1500),
              target: allowed.path,
            })
          }

          if (kind === 'dsh-plugin-add') {
            // target — спецификация установки, вид github:владелец/репозиторий.
            const spec = typeof body?.target === 'string' ? body.target.trim() : ''
            if (!/^github:mikhailnarzik-source\/[a-z0-9-]+$/i.test(spec)) {
              return json({ ok: false, message: 'ожидался github:mikhailnarzik-source/<репозиторий>' })
            }
            const cli = findCli(env)
            if (cli === '') return json({ ok: false, message: cliNotFoundMessage(env) })
            const result = await run(undefined, cli, ['plugin', '--profile', 'desktop', 'add', spec])
            return json({
              ok: result.ok,
              message: result.ok ? 'установлено — перезапусти DSH' : 'установка не удалась',
              output: result.output.slice(-1200),
            })
          }

          if (kind === 'dsh-plugin-update') {
            // target — спецификация установки, plugin — имя пакета для удаления.
            const spec = typeof body?.target === 'string' ? body.target.trim() : ''
            const packageName = typeof body?.plugin === 'string' ? body.plugin.trim() : ''
            if (!/^github:mikhailnarzik-source\/[a-z0-9-]+$/i.test(spec)) {
              return json({ ok: false, message: 'ожидался github:mikhailnarzik-source/<репозиторий>' })
            }
            if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(packageName)) {
              return json({ ok: false, message: 'укажи имя пакета плагина' })
            }
            const cli = findCli(env)
            if (cli === '') return json({ ok: false, message: cliNotFoundMessage(env) })
            const removed = await run(undefined, cli, ['plugin', '--profile', 'desktop', 'remove', packageName])
            const added = await run(undefined, cli, ['plugin', '--profile', 'desktop', 'add', spec])
            return json({
              ok: added.ok,
              message: added.ok ? 'обновлено — перезапусти DSH' : 'обновление не удалось',
              output: (removed.output + '\n' + added.output).trim().slice(-1500),
            })
          }

          if (kind === 'copy-text') {
            // Буфер обмена заполняет host: в окне приложения navigator.clipboard
            // может быть недоступен, и копирование молча не срабатывало.
            const text = typeof body?.text === 'string' ? body.text : ''
            if (text === '') return json({ ok: false, message: 'нечего копировать' })
            const copied = await copyToClipboard(env, text)
            return json({ ok: copied, message: copied ? 'скопировано' : 'не удалось скопировать' })
          }

          if (kind === 'download-file') {
            const url = typeof body?.target === 'string' ? body.target.trim() : ''
            if (!/^https?:\/\/[^\s]+$/i.test(url)) return json({ ok: false, message: 'скачивать можно только http/https' })
            const name = typeof body?.name === 'string' && body.name !== '' ? body.name : url.split('/').pop() || 'download.bin'
            const safeName = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'download.bin'
            const folder = env.pathApi.join(env.home, 'Downloads')
            const target = env.pathApi.join(folder, safeName)
            try {
              const response = await fetch(url)
              if (!response.ok) return json({ ok: false, message: 'сервер ответил ' + response.status })
              const buffer = Buffer.from(await response.arrayBuffer())
              mkdirSync(folder, { recursive: true })
              writeFileSync(target, buffer)
              return json({ ok: true, message: 'сохранено в Загрузки', target })
            } catch (error) {
              return json({ ok: false, message: 'не удалось скачать: ' + String(error?.message ?? error) })
            }
          }

          if (kind === 'save-as') {
            const allowed = openTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'файл не найден: ' + allowed.path })
            const result = await saveFileDialog(env, allowed.path)
            return json({ ok: result.ok, message: result.message, target: result.target ?? allowed.path })
          }

          if (kind === 'list-editors') {
            const editors = detectEditors(env, editorState)
            const list = []
            for (const editor of editors) {
              list.push({
                id: editor.id,
                name: editor.name,
                icon: await extractIcon(env, editor.executable || ''),
                default: editor.id === 'notepad',
              })
            }
            const last = list.find((editor) => editor.id === editorState.lastEditorId) ?? null
            const allowed = typeof body?.target === 'string' && body.target.trim() !== '' ? openTarget() : { ok: false }
            const targetPath = allowed.ok ? allowed.path : undefined
            const defaultApp = targetPath === undefined ? null : await defaultAppFor(env, targetPath)
            const apps = targetPath === undefined ? [] : await appsForFile(env, targetPath)
            return json({ ok: true, editors: list, last, defaultApp, apps })
          }

          if (kind === 'open-with') {
            const allowed = openTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'файл не найден: ' + allowed.path })
            const appPath = typeof body?.app === 'string' ? body.app : ''
            if (!applicationAvailable(env, appPath)) return json({ ok: false, message: 'программа не найдена' })
            const opened = await openWithApplication(env, appPath, allowed.path)
            return json({ ok: opened.ok, message: opened.ok ? 'открыто' : opened.message })
          }

          if (kind === 'pick-editor') {
            const chosen = await chooseApplication(env)
            if (!chosen.ok) return json({ ok: false, message: chosen.message })
            const base = env.pathApi.basename(chosen.path).replace(/\.(exe|app)$/i, '') || 'Программа'
            const id = 'custom-' + editorState.custom.length
            addCustomEditor(editorState, { id, name: base, command: chosen.path })
            return json({ ok: true, editor: { id, name: base }, target: chosen.path })
          }

          if (kind === 'open-in-editor') {
            const allowed = openTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'файл не найден: ' + allowed.path })
            const requested = typeof body?.editor === 'string' ? body.editor : ''
            const editor = await openInEditor(env, editorState, allowed.path, requested !== '' ? requested : editorState.lastEditorId)
            return json({ ok: editor.ok, message: editor.ok ? 'открыто в ' + editor.name : editor.message, target: allowed.path })
          }

          if (kind === 'open-url') {
            // Ссылки открываем только http/https: никаких file:// и shell-команд.
            const url = typeof body?.target === 'string' ? body.target.trim() : ''
            if (!isSafeHttpUrl(url)) return json({ ok: false, message: 'ссылка должна начинаться с http:// или https://' })
            const opened = await openUrl(env, url)
            return json({ ok: opened.ok, message: opened.ok ? 'открываю ссылку' : opened.message, target: url })
          }

          if (kind === 'open-file') {
            const allowed = openTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'файл не найден: ' + allowed.path })
            return json(await openFileAuto(allowed.path))
          }

          if (kind === 'reveal-file') {
            const allowed = openTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'файл не найден: ' + allowed.path })
            const opened = await revealPath(env, allowed.path)
            return json({
              ok: opened.ok,
              message: opened.ok ? 'показываю в папке' : opened.message,
              target: allowed.path,
            })
          }

          if (kind === 'open-folder') {
            const allowed = openTarget()
            if (!allowed.ok) return json({ ok: false, message: allowed.message })
            if (!env.exists(allowed.path)) return json({ ok: false, message: 'каталог не найден: ' + allowed.path })
            const opened = await openPath(env, allowed.path)
            return json({
              ok: opened.ok,
              message: opened.ok ? 'открываю: ' + allowed.path : opened.message,
              target: allowed.path,
            })
          }

          return json({ ok: false, message: 'неизвестное действие: ' + kind })
        },
      })
    }, 'dsh-cards: action route')
  } catch (error) {
    console.error('[dsh-cards] маршрут действий недоступен:', error)
  }
}
