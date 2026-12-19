import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runnerImport } from 'vite'

// Use the same Vite CSS imports and token resolution as the desktop contrast checks.
const root = resolve(import.meta.dirname, '../../..')
const { module: { mobileThemes } } = await runnerImport(resolve(import.meta.dirname, '../../renderer/mobileThemes.ts'), {
  root, configFile: false, resolve: { alias: { '@orbit/design-system': resolve(root, 'src/design-system') } },
})
writeFileSync(process.argv[2], `extension MobileTheme {
    static let builtIns: [MobileTheme] = [
${mobileThemes.map(({ id, label, light, colors, tint }) => {
  const entries = Object.entries(colors).map(([key, value]) => `"${key}": 0x${value.toString(16).padStart(8, '0')}`)
  return `        .init(id: "${id}", label: ${JSON.stringify(label)}, light: ${light}, colors: [${entries.join(', ')}], tint: ${tint}),`
}).join('\n')}
    ]
}
`)
