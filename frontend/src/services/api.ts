import type { Application } from '../types'

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
  })
  let payload: T & { error?: string }
  try {
    payload = (await response.json()) as T & { error?: string }
  } catch {
    throw new Error('The server returned an invalid response.')
  }
  if (!response.ok) throw new Error(payload.error || 'The request could not be completed.')
  return payload
}

export function filePayload(file: File): Promise<{ name: string; mimeType: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result)
      resolve({ name: file.name, mimeType: file.type, data: result.split(',')[1] || '' })
    }
    reader.onerror = () => reject(new Error('Could not read the selected file.'))
    reader.readAsDataURL(file)
  })
}

export function paymentLabel(status: Application['paymentStatus']) {
  return { pending: 'Payment pending', success: 'Payment successful', failure: 'Payment failed' }[status]
}
