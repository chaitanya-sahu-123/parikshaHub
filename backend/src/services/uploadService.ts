import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { UploadKind, UploadRow, ValidatedUpload } from '../types/models.js'
import { now } from '../utils/http.js'

const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
}

export async function saveUpload(
  uploadDir: string,
  upload: ValidatedUpload,
  kind: UploadKind,
  userId: string,
  applicationId: string,
): Promise<UploadRow> {
  const filename = `${crypto.randomUUID()}${MIME_EXTENSIONS[upload.mimeType]}`
  await fs.promises.writeFile(path.join(uploadDir, filename), upload.data, { flag: 'wx', mode: 0o600 })
  return {
    id: crypto.randomUUID(),
    filename,
    original_name: upload.originalName,
    mime_type: upload.mimeType,
    byte_size: upload.data.length,
    kind,
    user_id: userId,
    application_id: applicationId,
    created_at: now(),
  }
}

export function insertUpload(db: DatabaseSync, upload: UploadRow): void {
  db.prepare(`
    INSERT INTO uploads (id, filename, original_name, mime_type, byte_size, kind, user_id, application_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    upload.id,
    upload.filename,
    upload.original_name,
    upload.mime_type,
    upload.byte_size,
    upload.kind,
    upload.user_id,
    upload.application_id,
    upload.created_at,
  )
}

export async function removeUploadFiles(uploadDir: string, uploads: Array<UploadRow | null>): Promise<void> {
  await Promise.all(uploads.filter((upload): upload is UploadRow => upload !== null)
    .map((upload) => fs.promises.rm(path.join(uploadDir, upload.filename), { force: true })))
}
