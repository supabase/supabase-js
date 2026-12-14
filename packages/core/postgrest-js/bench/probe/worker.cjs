const { workerData, parentPort } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const ts = require(workerData.ts)
const cache = new Map()
const out = []
for (const job of workerData.jobs) {
  const cfgPath = path.join(job.dir, 'tsconfig.json')
  const cfg = ts.parseJsonConfigFileContent(
    JSON.parse(fs.readFileSync(cfgPath, 'utf8')),
    ts.sys,
    job.dir
  )
  const host = ts.createCompilerHost(cfg.options)
  const orig = host.getSourceFile
  host.getSourceFile = (f, lang, onErr) => {
    if (f.startsWith(job.dir)) return orig.call(host, f, lang, onErr)
    let sf = cache.get(f)
    if (!sf) {
      sf = orig.call(host, f, lang, onErr)
      cache.set(f, sf)
    }
    return sf
  }
  const program = ts.createProgram(cfg.fileNames, cfg.options, host)
  // 'probe' checks only the probe file, as a consumer of the built .d.ts with skipLibCheck does; 'all'
  // checks src first, as tsc -p does.
  const probe = program.getSourceFile(path.join(job.dir, 'p.ts'))
  const diags =
    workerData.check === 'all'
      ? ts.getPreEmitDiagnostics(program)
      : [
          ...program.getOptionsDiagnostics(),
          ...program.getGlobalDiagnostics(),
          ...program.getSyntacticDiagnostics(probe),
          ...program.getSemanticDiagnostics(probe),
        ]
  const lines = diags.map(
    (d) =>
      'error TS' +
      d.code +
      ': ' +
      ts.flattenDiagnosticMessageText(d.messageText, '\n').split('\n')[0]
  )
  out.push({ kind: job.kind, i: job.i, lines })
}
parentPort.postMessage(out)
