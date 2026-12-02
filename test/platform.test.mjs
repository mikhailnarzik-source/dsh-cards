/**
 * Платформенный слой команд `lib/platform.mjs`.
 *
 * darwin/linux проверяются на Windows: `spawn`, `exists`, `readdir` подменены,
 * поэтому команды собираются и запускаются ровно так, как на macOS/Linux, без
 * реальных программ. Windows-ветки проверяются на настоящей платформе с
 * подменённым `spawn` — живые Explorer/PowerShell не запускаются.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  appleScriptString,
  applicationAvailable,
  appsForFile,
  chooseApplication,
  cliCandidates,
  cliNotFoundMessage,
  clipboardPlan,
  commandMissingMessage,
  copyToClipboard,
  createHostEnv,
  defaultAppFor,
  expandPathTemplate,
  explorerTarget,
  extractIcon,
  fileIcon,
  findCli,
  findExecutable,
  hasFileAssociation,
  isSafeHttpUrl,
  launchDetached,
  openPath,
  openPathCommand,
  openUrl,
  openUrlCommand,
  openWithApplication,
  openWithApplicationCommand,
  revealPath,
  revealPathCommand,
  runCapture,
  saveFileDialog,
  searchDirs,
} from '../lib/platform.mjs'
import { createTestEnv, fakeChild } from './support/fake-host.mjs'

const APPS_SCRIPT = fileURLToPath(new URL('../apps.ps1', import.meta.url))

/* ------------------------------------------------------------------ */
/* Окружение и поиск программ                                          */
/* ------------------------------------------------------------------ */

test('createHostEnv: darwin берёт HOME и posix-пути', () => {
  const env = createHostEnv({ platform: 'darwin', env: { HOME: '/Users/mac' }, home: undefined })
  assert.equal(env.platform, 'darwin')
  assert.equal(env.home, '/Users/mac')
  assert.equal(env.pathApi, path.posix)
  assert.equal(env.pathApi.sep, '/')
})

test('createHostEnv: win32 берёт USERPROFILE и win32-пути', () => {
  const env = createHostEnv({ platform: 'win32', env: { USERPROFILE: 'C:\\Users\\win' }, home: undefined })
  assert.equal(env.home, 'C:\\Users\\win')
  assert.equal(env.pathApi, path.win32)
  assert.equal(env.pathApi.sep, '\\')
})

test('expandPathTemplate: Windows разворачивает %VAR%, неизвестная — пусто', () => {
  const { env } = createTestEnv('win32', { vars: { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local' } })
  assert.equal(
    expandPathTemplate(env, '%LOCALAPPDATA%/Programs/Code/Code.exe'),
    'C:\\Users\\t\\AppData\\Local/Programs/Code/Code.exe',
  )
  assert.equal(expandPathTemplate(env, '%NOPE%/x'), '')
})

test('expandPathTemplate: macOS разворачивает ~ и $HOME', () => {
  const { env } = createTestEnv('darwin', { home: '/Users/mac' })
  assert.equal(expandPathTemplate(env, '~/Applications/Code.app'), '/Users/mac/Applications/Code.app')
  assert.equal(expandPathTemplate(env, '$HOME/bin/code'), '/Users/mac/bin/code')
  assert.equal(expandPathTemplate(env, '${HOME}/bin/code'), '/Users/mac/bin/code')
  assert.equal(expandPathTemplate(env, '$UNKNOWN/bin/code'), '')
})

test('searchDirs: darwin добавляет стандартные каталоги и ~/.local/bin', () => {
  const { env } = createTestEnv('darwin', {
    home: '/Users/mac',
    vars: { PATH: '/usr/bin:/usr/local/bin:/usr/bin' },
  })
  const dirs = searchDirs(env)
  assert.deepEqual(dirs.slice(0, 3), ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'])
  assert.ok(dirs.includes('/Users/mac/.local/bin'))
  assert.equal(dirs.filter((item) => item === '/usr/bin').length, 1, 'PATH не дублируется')
})

test('searchDirs: Windows делит PATH по «;»', () => {
  const { env } = createTestEnv('win32', { vars: { PATH: 'C:\\Tools;C:\\Windows' } })
  assert.deepEqual(searchDirs(env).slice(0, 2), ['C:\\Tools', 'C:\\Windows'])
})

test('findExecutable: darwin находит программу в PATH', () => {
  const { env } = createTestEnv('darwin', {
    home: '/Users/mac',
    vars: { PATH: '/usr/local/bin:/usr/bin' },
    executables: ['/usr/local/bin/code'],
  })
  assert.equal(findExecutable(env, 'code'), '/usr/local/bin/code')
  assert.equal(findExecutable(env, 'nope'), '')
})

test('findExecutable: Windows учитывает PATHEXT (.cmd)', () => {
  const { env } = createTestEnv('win32', {
    vars: { PATH: 'C:\\Tools', PATHEXT: '.COM;.EXE;.BAT;.CMD' },
    executables: ['C:\\Tools\\code.cmd'],
  })
  // Расширение берётся из PATHEXT (верхний регистр), ФС Windows регистр не различает.
  assert.equal(findExecutable(env, 'code').toLowerCase(), 'c:\\tools\\code.cmd')
})

test('findExecutable: прямой путь с пробелами и кириллицей', () => {
  const target = '/Users/mac/Мои программы/Редактор/Code'
  const { env } = createTestEnv('darwin', { files: [target] })
  assert.equal(findExecutable(env, target), target)
})

test('findExecutable: пустая команда не ищется', () => {
  const { env, calls } = createTestEnv('darwin')
  assert.equal(findExecutable(env, ''), '')
  assert.equal(calls.length, 0, 'поиск не запускает процессы')
})

/* ------------------------------------------------------------------ */
/* Сборка команд открытия (чистые функции)                             */
/* ------------------------------------------------------------------ */

test('openPathCommand: macOS — open, Windows — Explorer, Linux — xdg-open', () => {
  const darwin = createTestEnv('darwin').env
  const win = createTestEnv('win32').env
  const linux = createTestEnv('linux', { home: '/home/u' }).env
  assert.deepEqual(openPathCommand(darwin, '/Users/mac/отчёт.md'), { command: 'open', args: ['/Users/mac/отчёт.md'] })
  assert.deepEqual(openPathCommand(win, 'C:\\Мои файлы\\отчёт.md'), {
    command: 'explorer.exe',
    args: ['file:///C:/Мои%20файлы/отчёт.md'],
  })
  assert.deepEqual(openPathCommand(linux, '/home/u/отчёт.md'), { command: 'xdg-open', args: ['/home/u/отчёт.md'] })
})

test('explorerTarget: запятая и равно кодируются, кириллица остаётся литералами', () => {
  const win = createTestEnv('win32').env
  assert.equal(explorerTarget(win, 'C:\\dir\\a,b=c.txt'), 'file:///C:/dir/a%2Cb%3Dc.txt')
  assert.equal(explorerTarget(win, 'C:\\dir\\файл #1 100%.txt'), 'file:///C:/dir/файл%20%231%20100%25.txt')
  assert.equal(explorerTarget(win, 'C:\\dir\\file.txt'), 'file:///C:/dir/file.txt')
})

test('openPathCommand: путь с пробелами остаётся одним аргументом', () => {
  const darwin = createTestEnv('darwin').env
  const plan = openPathCommand(darwin, '/Users/mac/Мои документы/файл с пробелом.txt')
  assert.equal(plan.args.length, 1)
  assert.equal(plan.args[0], '/Users/mac/Мои документы/файл с пробелом.txt')
})

test('revealPathCommand: Windows /select, macOS -R, Linux — родительский каталог', () => {
  const darwin = createTestEnv('darwin').env
  const win = createTestEnv('win32').env
  const linux = createTestEnv('linux', { home: '/home/u' }).env
  assert.deepEqual(revealPathCommand(win, 'C:\\dir\\file.txt'), {
    command: 'explorer.exe',
    args: ['/select,file:///C:/dir/file.txt'],
  })
  assert.deepEqual(revealPathCommand(darwin, '/Users/mac/dir/file.txt'), { command: 'open', args: ['-R', '/Users/mac/dir/file.txt'] })
  assert.deepEqual(revealPathCommand(linux, '/home/u/dir/file.txt'), { command: 'xdg-open', args: ['/home/u/dir'] })
})

test('openUrlCommand: Windows — rundll32 (не cmd.exe), macOS — open, Linux — xdg-open', () => {
  const win = createTestEnv('win32').env
  const darwin = createTestEnv('darwin').env
  const linux = createTestEnv('linux', { home: '/home/u' }).env
  assert.equal(openUrlCommand(win, 'https://example.com').command, 'rundll32.exe')
  assert.notEqual(openUrlCommand(win, 'https://example.com').command.toLowerCase(), 'cmd.exe')
  assert.deepEqual(openUrlCommand(darwin, 'https://example.com'), { command: 'open', args: ['https://example.com'] })
  assert.deepEqual(openUrlCommand(linux, 'https://example.com'), { command: 'xdg-open', args: ['https://example.com'] })
})

test('openUrlCommand: URL с & и ; передаётся одним аргументом без оболочки', () => {
  const darwin = createTestEnv('darwin').env
  const url = 'https://example.com/search?q=a&b=c;d=e'
  const plan = openUrlCommand(darwin, url)
  assert.equal(plan.args.length, 1)
  assert.equal(plan.args[0], url)
})

test('openWithApplicationCommand: Windows только .exe, macOS — open -a', () => {
  const win = createTestEnv('win32').env
  const darwin = createTestEnv('darwin').env
  assert.deepEqual(openWithApplicationCommand(win, 'C:\\Apps\\editor.exe', 'C:\\f.txt'), { command: 'C:\\Apps\\editor.exe', args: ['C:\\f.txt'] })
  assert.equal(openWithApplicationCommand(win, 'C:\\Apps\\editor.cmd', 'C:\\f.txt'), null)
  assert.deepEqual(openWithApplicationCommand(darwin, '/Applications/Code.app', '/Users/mac/f.txt'), {
    command: 'open',
    args: ['-a', '/Applications/Code.app', '/Users/mac/f.txt'],
  })
})

test('applicationAvailable: платформенные правила', () => {
  const win = createTestEnv('win32', { files: ['C:\\Apps\\editor.exe', 'C:\\Apps\\shim.cmd'] }).env
  assert.equal(applicationAvailable(win, 'C:\\Apps\\editor.exe'), true)
  assert.equal(applicationAvailable(win, 'C:\\Apps\\shim.cmd'), false)
  assert.equal(applicationAvailable(win, 'C:\\Apps\\missing.exe'), false)
  const darwin = createTestEnv('darwin', { files: ['/Applications/Code.app'] }).env
  assert.equal(applicationAvailable(darwin, '/Applications/Code.app'), true)
  assert.equal(applicationAvailable(darwin, ''), false)
})

/* ------------------------------------------------------------------ */
/* Запуск: без shell, аргументы массивом                               */
/* ------------------------------------------------------------------ */

test('runCapture: аргументы массивом, shell:false, код 0 — успех', async () => {
  const { env, calls } = createTestEnv('darwin', {
    handler: () => ({ code: 0, stdout: 'ok\n', stderr: 'warn\n' }),
  })
  const result = await runCapture(env, 'open', ['/Users/mac/файл.txt'])
  assert.equal(result.ok, true)
  assert.equal(result.stdout, 'ok\n')
  assert.equal(result.stderr, 'warn\n')
  assert.equal(calls[0].command, 'open')
  assert.deepEqual(calls[0].args, ['/Users/mac/файл.txt'])
  assert.equal(calls[0].options.shell, false)
  assert.equal(calls[0].options.windowsHide, true)
})

test('runCapture: ненулевой код — ошибка с кодом', async () => {
  const { env } = createTestEnv('darwin', { handler: () => ({ code: 2 }) })
  const result = await runCapture(env, 'open', ['/nope'])
  assert.equal(result.ok, false)
  assert.equal(result.code, 2)
})

test('runCapture: ENOENT отдаёт код ошибки', async () => {
  const { env } = createTestEnv('linux', { handler: () => ({ error: 'ENOENT' }) })
  const result = await runCapture(env, 'xdg-open', ['/tmp'])
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'ENOENT')
})

test('runCapture: Windows .cmd-обёртка запускается через ComSpec', async () => {
  const { env, calls } = createTestEnv('win32', {
    vars: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    handler: () => ({ code: 0 }),
  })
  await runCapture(env, 'C:\\Tools\\dsh.cmd', ['plugin', 'add', 'github:owner/repo'])
  assert.equal(calls[0].command, 'C:\\Windows\\System32\\cmd.exe')
  assert.deepEqual(calls[0].args, ['/c', 'C:\\Tools\\dsh.cmd', 'plugin', 'add', 'github:owner/repo'])
})

test('runCapture: таймаут завершает ожидание и убивает процесс', async () => {
  const { env, calls } = createTestEnv('darwin', { handler: () => ({ hang: true }) })
  const started = Date.now()
  const result = await runCapture(env, 'open', ['/slow'], { timeoutMs: 20 })
  assert.equal(result.timedOut, true)
  assert.equal(result.ok, false)
  assert.ok(Date.now() - started < 2000)
  assert.equal(calls.length, 1)
})

test('launchDetached: успех по событию spawn, процесс отделён', async () => {
  const { env, calls } = createTestEnv('darwin', { handler: () => ({}) })
  const result = await launchDetached(env, '/usr/local/bin/code', ['/Users/mac/файл.txt'])
  assert.equal(result.ok, true)
  assert.equal(calls[0].command, '/usr/local/bin/code')
  assert.deepEqual(calls[0].args, ['/Users/mac/файл.txt'])
  assert.equal(calls[0].options.detached, true)
  assert.equal(calls[0].options.shell, false)
})

test('launchDetached: ENOENT — понятная ошибка', async () => {
  const { env } = createTestEnv('darwin', { handler: () => ({ error: 'ENOENT' }) })
  const result = await launchDetached(env, 'missing', ['/tmp'])
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'ENOENT')
})

/* ------------------------------------------------------------------ */
/* Открытие файлов/папок/ссылок                                        */
/* ------------------------------------------------------------------ */

test('openPath darwin: open с путём; exit 0 — успех', async () => {
  const target = '/Users/mac/Рабочий стол/итог.md'
  const { env, calls } = createTestEnv('darwin')
  const result = await openPath(env, target)
  assert.equal(result.ok, true)
  assert.equal(calls[0].command, 'open')
  assert.deepEqual(calls[0].args, [target])
})

test('openPath darwin: open отсутствует — понятная ошибка', async () => {
  const { env } = createTestEnv('darwin', { handler: () => ({ error: 'ENOENT' }) })
  const result = await openPath(env, '/Users/mac/f.txt')
  assert.equal(result.ok, false)
  assert.equal(result.missing, true)
  assert.match(result.message, /системная команда «open»/)
})

test('openPath darwin: ошибка open попадает в сообщение', async () => {
  const { env } = createTestEnv('darwin', {
    handler: () => ({ code: 1, stderr: 'Unable to find application for file.txt\n' }),
  })
  const result = await openPath(env, '/Users/mac/file.txt')
  assert.equal(result.ok, false)
  assert.match(result.message, /Unable to find application/)
})

test('openPath win32: Explorer, процесс не ждём (код выхода не важен)', async () => {
  const { env, calls } = createTestEnv('win32', { handler: () => ({ code: 1 }) })
  const result = await openPath(env, 'C:\\dir\\file.txt')
  assert.equal(result.ok, true, 'Explorer нередко завершается с кодом 1, файл при этом открыт')
  assert.equal(calls[0].command, 'explorer.exe')
  assert.deepEqual(calls[0].args, ['file:///C:/dir/file.txt'])
})

test('revealPath darwin: open -R', async () => {
  const { env, calls } = createTestEnv('darwin')
  await revealPath(env, '/Users/mac/dir/файл.txt')
  assert.deepEqual(calls[0].args, ['-R', '/Users/mac/dir/файл.txt'])
})

test('openUrl darwin: ссылка открывается через open', async () => {
  const { env, calls } = createTestEnv('darwin')
  const result = await openUrl(env, 'https://example.com/?a=1&b=2')
  assert.equal(result.ok, true)
  assert.deepEqual(calls[0].args, ['https://example.com/?a=1&b=2'])
})

test('openUrl win32: rundll32, cmd.exe не вызывается', async () => {
  const { env, calls } = createTestEnv('win32')
  const result = await openUrl(env, 'https://example.com')
  assert.equal(result.ok, true)
  assert.equal(calls[0].command, 'rundll32.exe')
  assert.deepEqual(calls[0].args, ['url.dll,FileProtocolHandler', 'https://example.com'])
})

test('openWithApplication darwin: open -a с .app-пакетом', async () => {
  const { env, calls } = createTestEnv('darwin')
  const result = await openWithApplication(env, '/Applications/Code.app', '/Users/mac/f.txt')
  assert.equal(result.ok, true)
  assert.deepEqual(calls[0].args, ['-a', '/Applications/Code.app', '/Users/mac/f.txt'])
})

test('openWithApplication win32: .exe получает файл аргументом', async () => {
  const { env, calls } = createTestEnv('win32')
  const result = await openWithApplication(env, 'C:\\Apps\\editor.exe', 'C:\\file.txt')
  assert.equal(result.ok, true)
  assert.equal(calls[0].command, 'C:\\Apps\\editor.exe')
  assert.deepEqual(calls[0].args, ['C:\\file.txt'])
})

test('openWithApplication win32: не-.exe — отказ без запуска', async () => {
  const { env, calls } = createTestEnv('win32')
  const result = await openWithApplication(env, 'C:\\Apps\\editor.cmd', 'C:\\file.txt')
  assert.equal(result.ok, false)
  assert.match(result.message, /программа не найдена/)
  assert.equal(calls.length, 0)
})

/* ------------------------------------------------------------------ */
/* Проверка ссылки (анти-инъекции)                                     */
/* ------------------------------------------------------------------ */

test('isSafeHttpUrl: http(s) разрешён, опасные схемы и кавычки — нет', () => {
  assert.equal(isSafeHttpUrl('https://example.com/a?b=1&c=2'), true)
  assert.equal(isSafeHttpUrl('http://example.com/path;param'), true)
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false)
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false)
  assert.equal(isSafeHttpUrl('https://example.com/"onmouseover="x'), false)
  assert.equal(isSafeHttpUrl('https://example.com/?q=$(calc)'), false)
  assert.equal(isSafeHttpUrl('https://example.com/?q=`calc`'), false)
  assert.equal(isSafeHttpUrl('https://example.com/|calc'), false)
  assert.equal(isSafeHttpUrl(''), false)
})

/* ------------------------------------------------------------------ */
/* Буфер обмена                                                        */
/* ------------------------------------------------------------------ */

test('clipboardPlan: macOS pbcopy, Windows PowerShell, Linux ищет xclip', () => {
  assert.equal(clipboardPlan(createTestEnv('darwin').env).command, 'pbcopy')
  assert.equal(clipboardPlan(createTestEnv('win32').env).command, 'powershell.exe')
  const linux = createTestEnv('linux', { home: '/home/u', executables: ['/usr/bin/xclip'] }).env
  assert.deepEqual(clipboardPlan(linux), { command: '/usr/bin/xclip', args: ['-selection', 'clipboard'] })
  const bare = createTestEnv('linux', { home: '/home/u' }).env
  assert.equal(clipboardPlan(bare), null)
})

test('copyToClipboard darwin: текст уходит в stdin pbcopy', async () => {
  const { env, calls } = createTestEnv('darwin', { handler: () => ({ code: 0 }) })
  const copied = await copyToClipboard(env, 'привет мир')
  assert.equal(copied, true)
  assert.equal(calls[0].command, 'pbcopy')
  assert.equal(calls[0].options.shell, false)
})

test('copyToClipboard linux без утилит — false и без запуска', async () => {
  const { env, calls } = createTestEnv('linux', { home: '/home/u' })
  const copied = await copyToClipboard(env, 'текст')
  assert.equal(copied, false)
  assert.equal(calls.length, 0)
})

/* ------------------------------------------------------------------ */
/* Диалоги                                                             */
/* ------------------------------------------------------------------ */

test('chooseApplication win32: PowerShell OpenFileDialog, путь в ответе', async () => {
  const { env, calls } = createTestEnv('win32', {
    handler: () => ({ code: 0, stdout: 'C:\\Apps\\Мой редактор\\editor.exe\r\n' }),
  })
  const result = await chooseApplication(env)
  assert.equal(result.ok, true)
  assert.equal(result.path, 'C:\\Apps\\Мой редактор\\editor.exe')
  assert.equal(calls[0].command, 'powershell.exe')
  const script = calls[0].args[calls[0].args.length - 1]
  assert.match(script, /OpenFileDialog/)
  assert.match(script, /OutputEncoding.*UTF8/, 'кириллица в пути не ломается')
})

test('chooseApplication darwin: osascript choose application', async () => {
  const { env, calls } = createTestEnv('darwin', {
    handler: () => ({ code: 0, stdout: '/Applications/Visual Studio Code.app/\n' }),
  })
  const result = await chooseApplication(env)
  assert.equal(result.ok, true)
  assert.equal(result.path, '/Applications/Visual Studio Code.app')
  assert.equal(calls[0].command, 'osascript')
  assert.match(calls[0].args[1], /choose application/)
})

test('chooseApplication darwin: отмена диалога — понятный ответ', async () => {
  const { env } = createTestEnv('darwin', {
    handler: () => ({ code: 1, stderr: 'execution error: User canceled. (-128)' }),
  })
  const result = await chooseApplication(env)
  assert.equal(result.ok, false)
  assert.equal(result.canceled, true)
  assert.match(result.message, /отменён/)
})

test('chooseApplication linux: диалог недоступен, cmd не вызывается', async () => {
  const { env, calls } = createTestEnv('linux', { home: '/home/u' })
  const result = await chooseApplication(env)
  assert.equal(result.ok, false)
  assert.equal(result.unsupported, true)
  assert.match(result.message, /недоступен на Linux/)
  assert.equal(calls.length, 0)
})

test('saveFileDialog win32: PowerShell копирует файл и сообщает результат', async () => {
  const source = 'C:\\Мои файлы\\отчёт.md'
  const { env, calls } = createTestEnv('win32', {
    files: [source],
    handler: () => ({ code: 0, stdout: 'saved\r\n' }),
  })
  const result = await saveFileDialog(env, source)
  assert.equal(result.ok, true)
  assert.match(result.message, /файл сохранён/)
  const script = calls[0].args[calls[0].args.length - 1]
  assert.match(script, /SaveFileDialog/)
  assert.match(script, /Copy-Item/)
  assert.match(script, /-LiteralPath/)
})

test('saveFileDialog win32: отмена и ошибка копирования', async () => {
  const source = 'C:\\file.txt'
  const canceled = await saveFileDialog(
    createTestEnv('win32', { files: [source], handler: () => ({ code: 0, stdout: 'canceled\r\n' }) }).env,
    source,
  )
  assert.equal(canceled.ok, false)
  assert.match(canceled.message, /отменено/)

  const failed = await saveFileDialog(
    createTestEnv('win32', { files: [source], handler: () => ({ code: 0, stdout: 'failed: Отказано в доступе\r\n' }) }).env,
    source,
  )
  assert.equal(failed.ok, false)
  assert.match(failed.message, /Отказано в доступе/)
})

test('saveFileDialog darwin: osascript возвращает путь, файл копируется в Node', async () => {
  const source = '/Users/mac/ws/файл с пробелом.md'
  const target = '/Users/mac/Desktop/копия файла.md'
  const host = createTestEnv('darwin', {
    files: [source],
    handler: () => ({ code: 0, stdout: target + '\n' }),
  })
  const result = await saveFileDialog(host.env, source)
  assert.equal(result.ok, true)
  assert.equal(result.target, target)
  assert.deepEqual(host.copied, [{ source, target }])
  assert.equal(host.calls[0].command, 'osascript')
  assert.match(host.calls[0].args[1], /choose file name/)
})

test('saveFileDialog darwin: отмена — понятный ответ', async () => {
  const { env } = createTestEnv('darwin', {
    handler: () => ({ code: 1, stderr: 'execution error: User canceled. (-128)' }),
  })
  const result = await saveFileDialog(env, '/Users/mac/f.txt')
  assert.equal(result.ok, false)
  assert.match(result.message, /сохранение отменено/)
})

test('saveFileDialog linux: понятный отказ, без cmd/PowerShell', async () => {
  const { env, calls } = createTestEnv('linux', { home: '/home/u' })
  const result = await saveFileDialog(env, '/home/u/f.txt')
  assert.equal(result.ok, false)
  assert.equal(result.unsupported, true)
  assert.match(result.message, /недоступно на Linux/)
  assert.equal(calls.length, 0)
})

/* ------------------------------------------------------------------ */
/* Иконки/ассоциации                                                   */
/* ------------------------------------------------------------------ */

test('extractIcon: на macOS/Linux иконок нет и процессов нет', async () => {
  for (const platform of ['darwin', 'linux']) {
    const { env, calls } = createTestEnv(platform, { home: platform === 'darwin' ? '/Users/mac' : '/home/u' })
    assert.equal(await extractIcon(env, '/Applications/Code.app'), '')
    assert.equal(calls.length, 0)
  }
})

test('extractIcon win32: PowerShell отдаёт PNG data URL и кэшируется', async () => {
  let runs = 0
  const { env } = createTestEnv('win32', {
    files: ['C:\\Apps\\code.exe'],
    handler: () => { runs += 1; return { code: 0, stdout: 'iVBORw0KGgo=' } },
  })
  const first = await extractIcon(env, 'C:\\Apps\\code.exe')
  const second = await extractIcon(env, 'C:\\Apps\\code.exe')
  assert.equal(first, 'data:image/png;base64,iVBORw0KGgo=')
  assert.equal(second, first)
  assert.equal(runs, 1, 'повторный запрос берётся из кэша')
})

test('fileIcon: на macOS пусто, на Windows — иконка файла', async () => {
  const darwin = createTestEnv('darwin', { files: ['/Users/mac/f.txt'] })
  assert.equal(await fileIcon(darwin.env, '/Users/mac/f.txt'), '')
  const win = createTestEnv('win32', {
    files: ['C:\\f.txt'],
    handler: () => ({ code: 0, stdout: 'AAAA' }),
  })
  assert.equal(await fileIcon(win.env, 'C:\\f.txt'), 'data:image/png;base64,AAAA')
})

test('defaultAppFor: на macOS — нейтральный fallback без PowerShell', async () => {
  const { env, calls } = createTestEnv('darwin', { files: ['/Users/mac/f.txt'] })
  const app = await defaultAppFor(env, '/Users/mac/f.txt')
  assert.equal(app.name, 'Открыть (по умолчанию)')
  assert.equal(app.exe, '')
  assert.equal(app.icon, '')
  assert.equal(calls.length, 0)
})

test('defaultAppFor win32: разбирает команду из реестра и имя программы', async () => {
  const file = 'C:\\dir\\отчёт.md'
  const host = createTestEnv('win32', {
    files: [file, 'C:\\Apps\\viewer.exe'],
    handler: (command, args) => {
      const script = String(args?.[args.length - 1] ?? '')
      if (script.includes('UserChoice')) return { code: 0, stdout: '"C:\\Apps\\viewer.exe" "%1"\r\n' }
      return { code: 0, stdout: '' }
    },
  })
  const app = await defaultAppFor(host.env, file)
  assert.equal(app.exe, 'C:\\Apps\\viewer.exe')
  assert.equal(app.name, 'viewer')
})

test('hasFileAssociation: Windows смотрит assoc, POSIX — не нужно', async () => {
  const darwin = createTestEnv('darwin')
  assert.equal(await hasFileAssociation(darwin.env, '/Users/mac/f.md'), true)

  const win = createTestEnv('win32', {
    vars: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    handler: () => ({ code: 0, stdout: '.md=txtfile\r\n' }),
  })
  assert.equal(await hasFileAssociation(win.env, 'C:\\f.md'), true)

  const missing = createTestEnv('win32', {
    vars: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
    handler: () => ({ code: 1, stdout: 'не найден\r\n' }),
  })
  assert.equal(await hasFileAssociation(missing.env, 'C:\\f.md'), false)
})

test('appsForFile: Windows читает apps.ps1, macOS — пустой список', async () => {
  const darwin = createTestEnv('darwin', { files: ['/Users/mac/f.txt'] })
  assert.deepEqual(await appsForFile(darwin.env, '/Users/mac/f.txt'), [])

  const win = createTestEnv('win32', {
    files: [APPS_SCRIPT, 'C:\\Apps\\viewer.exe'],
    handler: () => ({ code: 0, stdout: JSON.stringify([{ command: 'C:\\Apps\\viewer.exe', name: 'Viewer', iconPath: '' }]) }),
  })
  const apps = await appsForFile(win.env, 'C:\\f.txt')
  assert.equal(apps.length, 1)
  assert.equal(apps[0].path, 'C:\\Apps\\viewer.exe')
  assert.equal(apps[0].name, 'Viewer')
})

/* ------------------------------------------------------------------ */
/* CLI DeepSeek Harness                                                */
/* ------------------------------------------------------------------ */

test('cliCandidates: пути по платформам', () => {
  const win = createTestEnv('win32', {
    vars: { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files' },
  }).env
  assert.match(cliCandidates(win)[0], /AppData\\Local\\Programs\\DeepSeek Harness.*dsh\.cmd$/)

  const darwin = createTestEnv('darwin', { home: '/Users/mac' }).env
  assert.ok(cliCandidates(darwin).includes('/usr/local/bin/dsh'))
  assert.ok(cliCandidates(darwin).includes('/opt/homebrew/bin/dsh'))
  assert.ok(cliCandidates(darwin).includes('/Users/mac/Library/Application Support/DeepSeek Harness/resources/runtime/cli/bin/dsh'))

  const linux = createTestEnv('linux', { home: '/home/u' }).env
  assert.ok(cliCandidates(linux).includes('/usr/local/bin/dsh'))
  assert.ok(cliCandidates(linux).includes('/home/u/.local/bin/dsh'))
})

test('findCli: macOS находит dsh в стандартном каталоге', () => {
  const { env } = createTestEnv('darwin', { home: '/Users/mac', executables: ['/opt/homebrew/bin/dsh'] })
  assert.equal(findCli(env), '/opt/homebrew/bin/dsh')
})

test('findCli: Windows находит dsh.cmd в PATH', () => {
  const { env } = createTestEnv('win32', {
    vars: { PATH: 'C:\\Tools', PATHEXT: '.CMD;.EXE' },
    executables: ['C:\\Tools\\dsh.cmd'],
  })
  assert.equal(findCli(env).toLowerCase(), 'c:\\tools\\dsh.cmd')
})

test('findCli: не найден — подсказка по платформе', () => {
  const darwin = createTestEnv('darwin', { home: '/Users/mac' }).env
  assert.equal(findCli(darwin), '')
  assert.match(cliNotFoundMessage(darwin), /\/usr\/local\/bin/)
  const linux = createTestEnv('linux', { home: '/home/u' }).env
  assert.match(cliNotFoundMessage(linux), /\.local\/bin/)
  const win = createTestEnv('win32').env
  assert.match(cliNotFoundMessage(win), /LOCALAPPDATA/)
})

test('commandMissingMessage: подсказка для Linux про xdg-utils', () => {
  const linux = createTestEnv('linux', { home: '/home/u' }).env
  assert.match(commandMissingMessage(linux, 'xdg-open'), /xdg-utils/)
  assert.match(commandMissingMessage(createTestEnv('darwin').env, 'open'), /системная команда/)
})

test('appleScriptString: экранирует кавычки и обратные слэши', () => {
  assert.equal(appleScriptString('файл "x" \\ y'), 'файл \\"x\\" \\\\ y')
})

test('fakeChild: событийная заглушка отдаёт ошибку и unref', async () => {
  const child = fakeChild({ error: 'ENOENT' })
  await new Promise((resolve) => child.once('error', resolve))
  assert.equal(child.unrefed, false)
})
