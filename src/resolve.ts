import { createRequire } from 'node:module'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Convert a `URL` or filesystem path to an absolute filesystem path. */
export function toFilePath(input: URL | string): string {
  if (input instanceof URL) return fileURLToPath(input)
  if (input.startsWith('file://')) return fileURLToPath(input)
  return isAbsolute(input) ? input : resolve(input)
}

/** Build a `NodeRequire` anchored at `fromUrl` (or this module when omitted). */
export function createAnchorRequire(fromUrl?: URL | string): NodeRequire {
  if (fromUrl === undefined) return createRequire(import.meta.url)
  const filePath = toFilePath(fromUrl)
  return createRequire(pathToFileURL(filePath))
}
