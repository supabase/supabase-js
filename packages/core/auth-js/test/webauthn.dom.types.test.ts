import * as path from 'node:path'
import * as ts from 'typescript'

// TypeScript reports file names with forward slashes on every platform.
const srcLibDir = path.resolve(__dirname, '../src/lib').split(path.sep).join('/')
const webauthnDomFile = path.posix.join(srcLibDir, 'webauthn.dom.ts')

/**
 * Type-checks `src/lib/webauthn.dom.ts` the way a consumer with `lib: ["dom"]` and
 * `skipLibCheck: false` would, in an isolated in-memory program. Only diagnostics from
 * that file and the given files are returned: consumers see declarations, not the
 * implementation of the other modules it pulls in.
 *
 * TypeScript 6's lib.dom.d.ts declares
 * `PublicKeyCredential.toJSON(): RegistrationResponseJSON | AuthenticationResponseJSON`
 * using the DOM lib's own JSON types, which differ from auth-js's types of the same names.
 * The repo's TypeScript version types that method as returning `any`, so the declaration
 * below stands in for the newer DOM lib by giving `toJSON()` a return type that auth-js's
 * JSON types are not assignable to.
 */
function typeCheck(files: Record<string, string>): string[] {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    types: [],
    strict: true,
    skipLibCheck: false,
    noEmit: true,
  }
  const virtualFiles = new Map(
    Object.entries(files).map(([name, text]) => [path.posix.join(srcLibDir, name), text])
  )
  const host = ts.createCompilerHost(options)
  const { getSourceFile, fileExists, readFile } = host
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const text = virtualFiles.get(fileName)
    return text !== undefined
      ? ts.createSourceFile(fileName, text, languageVersion)
      : getSourceFile.call(host, fileName, languageVersion, ...rest)
  }
  host.fileExists = (fileName) => virtualFiles.has(fileName) || fileExists.call(host, fileName)
  host.readFile = (fileName) => virtualFiles.get(fileName) ?? readFile.call(host, fileName)

  const program = ts.createProgram([...virtualFiles.keys()], options, host)
  return ts.getPreEmitDiagnostics(program).flatMap((d) => {
    const fileName = d.file?.fileName
    if (!fileName || (fileName !== webauthnDomFile && !virtualFiles.has(fileName))) return []
    const message = ts.flattenDiagnosticMessageText(d.messageText, '\n')
    return [`${path.posix.basename(fileName)}: ${message}`]
  })
}

describe('webauthn.dom types', () => {
  test('PublicKeyCredentialFuture does not conflict with a typed DOM PublicKeyCredential.toJSON', () => {
    const diagnostics = typeCheck({
      '__dom_lib_toJSON__.d.ts': `
        interface DomLibPublicKeyCredentialJSON {
          readonly domLibOnly: true
        }
        interface PublicKeyCredential {
          toJSON(): DomLibPublicKeyCredentialJSON
        }
      `,
      '__consumer__.ts': `
        import type {
          AuthenticationCredential,
          AuthenticationResponseJSON,
          RegistrationCredential,
          RegistrationResponseJSON,
        } from './webauthn.dom'

        declare const registration: RegistrationCredential
        declare const authentication: AuthenticationCredential

        export const registrationJSON: RegistrationResponseJSON = registration.toJSON()
        export const authenticationJSON: AuthenticationResponseJSON = authentication.toJSON()
      `,
    })

    expect(diagnostics).toEqual([])
  }, 30000)
})
