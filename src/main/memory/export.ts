import { constants } from 'node:fs'
import { open, unlink } from 'node:fs/promises'
import { extname, basename } from 'node:path'

export function safePDFName(name: string): string {
  const clean = basename(name)
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_')
    .trim()
    .slice(0, 180)

  if (!clean || clean === '.' || clean === '..') {
    return 'document.pdf'
  }

  return extname(clean).toLowerCase() === '.pdf'
    ? clean
    : clean + '.pdf'
}

export async function exportPDF(
  destination: string,
  content: Buffer,
): Promise<void> {
  if (
    extname(destination).toLowerCase() !== '.pdf' ||
    !content.length ||
    content.length > 20 * 1024 * 1024 ||
    !content.subarray(0, 1024).includes('%PDF-')
  ) {
    throw new Error('Invalid PDF export.')
  }

  // Never overwrite an existing file or follow a symlink.
  const file = await open(
    destination,
    constants.O_WRONLY |
    constants.O_CREAT |
    constants.O_EXCL |
    constants.O_NOFOLLOW,
    0o600,
  )

  try {
    await file.writeFile(content)
    await file.sync()
  } catch (error) {
    await file.close()
    await unlink(destination).catch(() => {})
    throw error
  }

  await file.close()
}
