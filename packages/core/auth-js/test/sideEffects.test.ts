import * as fs from 'fs'
import * as path from 'path'

const root = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

// Maps a `sideEffects` entry to the source file it was built from, so the
// list stays correct without running the build first.
const sourceOf = (entry: string) =>
  entry.replace(/^\.\/dist\/(main|module)\//, './src/').replace(/\.js$/, '.ts')

describe('package.json sideEffects', () => {
  test('is an array of files that exist in src', () => {
    expect(Array.isArray(pkg.sideEffects)).toBe(true)
    for (const entry of pkg.sideEffects as string[]) {
      expect(fs.existsSync(path.join(root, sourceOf(entry)))).toBe(true)
    }
  })

  test('lists every module that calls polyfillGlobalThis() at load time', () => {
    const listed = new Set(pkg.sideEffects as string[])
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((dirent) => {
        const full = path.join(dir, dirent.name)
        return dirent.isDirectory() ? walk(full) : [full]
      })

    const modulesWithTopLevelCall = walk(path.join(root, 'src'))
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => /^polyfillGlobalThis\(\)/m.test(fs.readFileSync(file, 'utf8')))
      .map((file) => './' + path.relative(root, file).split(path.sep).join('/'))

    expect(modulesWithTopLevelCall).toEqual(['./src/GoTrueClient.ts'])
    for (const file of modulesWithTopLevelCall) {
      expect(listed.has(file)).toBe(true)
      expect(listed.has(file.replace('./src/', './dist/main/').replace(/\.ts$/, '.js'))).toBe(true)
      expect(listed.has(file.replace('./src/', './dist/module/').replace(/\.ts$/, '.js'))).toBe(
        true
      )
    }
  })
})
