import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'

/** Every built module of a directory, as paths relative to it, in a fixed order */
async function builtModules(directory: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && /\.[cm]?js$/.test(entry.name))
        found.push(relative(directory, path))
    }
  }
  await walk(directory)
  return found.sort()
}

/**
 * Identifies the planner build the cache was written by: the wasm (the package rebuilds it in place, so its size and
 * mtime) and the JavaScript beside it, by content. The wrapper is part of what a plan means (it decides which results
 * carry a key proof, for one), and a rebuild of it leaves the wasm as it was. `'unknown'` when either cannot be read.
 */
export async function plannerStampOf(wasmPath: string, wrapperDirectory: string): Promise<string> {
  try {
    const wasm = await stat(wasmPath)
    const modules = await builtModules(wrapperDirectory)
    if (modules.length === 0) return 'unknown'
    const wrapper = createHash('sha256')
    for (const module of modules) {
      const content = createHash('sha256')
        .update(await readFile(join(wrapperDirectory, module)))
        .digest('hex')
      wrapper.update(`${module}\0${content}\n`)
    }
    return `${wasm.size}:${Math.round(wasm.mtimeMs)}:${wrapper.digest('hex')}`
  } catch {
    return 'unknown'
  }
}
