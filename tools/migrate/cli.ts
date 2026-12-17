import { applyImport, planImport } from './compare'

const [, , mode, backup, staged] = process.argv
if (!backup || !staged || process.argv.length !== 5 || (mode !== '--apply' && mode !== '--dry-run')) {
  throw new Error('Use --dry-run or --apply followed by the backup and staged profile directories')
}
const report = await planImport(backup, staged)
const result = mode === '--apply' && !report.conflicts ? await applyImport(report) : report
console.log(JSON.stringify(result, null, 2))
if (result.conflicts) process.exitCode = 1
