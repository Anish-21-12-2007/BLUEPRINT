import { packager } from '@electron/packager'
import { createHash } from 'node:crypto'
import { readFile, writeFile, cp, mkdtemp, mkdir, unlink, rm } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

if (process.platform !== 'win32') {
  throw new Error('The portable Windows x64 package can only be created on Windows.')
}

const root = process.cwd()
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const version = manifest.version
const outRoot = path.join(root, 'out', 'release-preparation')
const stageRoot = path.resolve(root, '.cache', 'tmp')
await mkdir(stageRoot, { recursive: true })
const stage = await mkdtemp(path.join(stageRoot, 'blueprint-release-'))
const zipPath = path.join(outRoot, `Blueprint-v${version}-win-x64.zip`)
const quotePowerShell = (value) => `'${value.replaceAll("'", "''")}'`

try {
  await mkdir(outRoot, { recursive: true })
  await cp(path.join(root, 'dist'), path.join(stage, 'dist'), { recursive: true })
  await writeFile(
    path.join(stage, 'package.json'),
    JSON.stringify({
      name: manifest.name,
      version,
      main: manifest.main,
      productName: manifest.productName,
    }),
  )

  const packageDirectories = await packager({
    dir: stage,
    name: manifest.productName,
    platform: 'win32',
    arch: 'x64',
    electronVersion: manifest.devDependencies.electron,
    out: outRoot,
    overwrite: true,
    tmpdir: stageRoot,
    download: { cacheRoot: path.resolve(root, '.cache', 'electron') },
    asar: true,
    prune: false,
  })
  const appDirectory = packageDirectories[0]

  const notices = []
  for (const packageName of ['electron', 'react', 'react-dom', 'scheduler', 'three', 'zod']) {
    const licensePath = path.join(root, 'node_modules', packageName, 'LICENSE')
    const licenseText = await readFile(licensePath, 'utf8')
    notices.push(`===== ${packageName} =====\n${licenseText.trim()}`)
  }
  await writeFile(
    path.join(appDirectory, 'THIRD_PARTY_NOTICES.txt'),
    `Blueprint v${version} includes the following runtime software.\n\n${notices.join('\n\n')}\n`,
    'utf8',
  )
  await writeFile(
    path.join(appDirectory, 'README-WINDOWS.txt'),
    [
      `Blueprint v${version} - Windows x64`,
      '',
      'Extract the complete ZIP, then open Blueprint.exe. Keep the executable beside its resources folder.',
      'Blueprint works offline for assembly editing and deterministic mechanical simulation. AI providers are optional.',
      'This build is unsigned. Windows may block it under your organization or device security policy.',
      'Do not disable Windows security. Obtain a trusted signed build from its publisher when available.',
      '',
      'Third-party notices: THIRD_PARTY_NOTICES.txt and Electron runtime license files.',
    ].join('\r\n'),
    'utf8',
  )

  await unlink(zipPath).catch((error) => {
    if (error?.code !== 'ENOENT') throw error
  })
  const archiveInput = `${appDirectory}${path.sep}*`
  const command = `$ErrorActionPreference = 'Stop'; Compress-Archive -Path ${quotePowerShell(archiveInput)} -DestinationPath ${quotePowerShell(zipPath)} -CompressionLevel Optimal`
  const compressed = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  })
  if (compressed.status !== 0) {
    throw new Error(`Windows ZIP creation failed (exit ${compressed.status ?? 'unknown'}).`)
  }

  const archive = await readFile(zipPath)
  const sha256 = createHash('sha256').update(archive).digest('hex')
  console.log(`Windows x64 package: ${zipPath}`)
  console.log(`ZIP bytes: ${archive.byteLength}`)
  console.log(`SHA-256: ${sha256}`)
  console.log(`Packaged application directory: ${appDirectory}`)
  console.log('Authenticode status must be verified on Blueprint.exe; this package is unsigned.')
} finally {
  await rm(stage, { recursive: true, force: true })
}
