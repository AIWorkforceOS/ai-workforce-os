import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Unit } from '@/lib/types'

const GRAPH_VERSION = process.env.META_GRAPH_API_VERSION?.trim() || 'v27.0'
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`
const REQUEST_TIMEOUT_MS = 20_000

export type MetaWhatsappConfig = {
  accessToken: string
  phoneNumberId: string
  wabaId: string | null
}

export class MetaWhatsappError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'MetaWhatsappError'
  }
}

function encryptionKey(): Buffer {
  const raw = process.env.META_CREDENTIALS_ENCRYPTION_KEY?.trim()
  if (!raw) throw new Error('Chave de proteção das credenciais Meta não configurada.')
  const key = /^[a-f\d]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  if (key.length !== 32) throw new Error('META_CREDENTIALS_ENCRYPTION_KEY precisa ter 32 bytes.')
  return key
}

export function encryptMetaCredential(value: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`
}

export function decryptMetaCredential(value: string): string {
  const [version, ivRaw, tagRaw, encryptedRaw] = value.split('.')
  if (version !== 'v1' || !ivRaw || !tagRaw || !encryptedRaw) throw new Error('Credencial Meta cifrada inválida.')
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivRaw, 'base64url'))
  decipher.setAuthTag(Buffer.from(tagRaw, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(encryptedRaw, 'base64url')), decipher.final()]).toString('utf8')
}

export function getMetaWhatsappConfig(unit: Unit): MetaWhatsappConfig | null {
  if (unit.whatsapp_connection_mode !== 'official') return null
  const accessToken = unit.meta_whatsapp_access_token_encrypted
    ? decryptMetaCredential(unit.meta_whatsapp_access_token_encrypted)
    : (process.env.META_WHATSAPP_ACCESS_TOKEN || process.env.META_SYSTEM_USER_TOKEN)?.trim()
  const phoneNumberId = unit.meta_whatsapp_phone_number_id?.trim()
  if (!accessToken || !phoneNumberId) return null
  return {
    accessToken,
    phoneNumberId,
    wabaId: unit.meta_whatsapp_waba_id?.trim() || null,
  }
}

async function graphJson<T>(path: string, accessToken: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${GRAPH_URL}/${path.replace(/^\/+/, '')}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const body = (await response.json().catch(() => null)) as T & { error?: { message?: string } }
  if (!response.ok) throw new MetaWhatsappError(body?.error?.message || `Meta WhatsApp retornou status ${response.status}`, response.status)
  return body
}

export async function exchangeEmbeddedSignupCode(code: string): Promise<string> {
  const appId = process.env.META_APP_ID?.trim()
  const appSecret = (process.env.META_WHATSAPP_APP_SECRET || process.env.META_APP_SECRET)?.trim()
  if (!appId || !appSecret) throw new Error('Aplicativo Meta da Alizo não está configurado no servidor.')
  const url = new URL(`${GRAPH_URL}/oauth/access_token`)
  url.searchParams.set('client_id', appId)
  url.searchParams.set('client_secret', appSecret)
  url.searchParams.set('code', code)
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  const body = (await response.json().catch(() => null)) as { access_token?: string; error?: { message?: string } } | null
  if (!response.ok || !body?.access_token) throw new Error(body?.error?.message || 'A Meta não aceitou a autorização temporária.')
  return body.access_token
}

export async function validateEmbeddedSignup(params: {
  temporaryToken: string
  wabaId: string
  phoneNumberId?: string
  expectedPhone?: string | null
}) {
  type Phone = { id: string; display_phone_number?: string; verified_name?: string; status?: string }
  const numbers = await graphJson<{ data?: Phone[] }>(
    `${params.wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,status`, params.temporaryToken,
  )
  const expectedDigits = params.expectedPhone?.replace(/\D/g, '')
  const phone = params.phoneNumberId
    ? numbers.data?.find((item) => item.id === params.phoneNumberId)
    : numbers.data?.find((item) => item.display_phone_number?.replace(/\D/g, '') === expectedDigits)
  if (!phone) {
    throw new Error('O número selecionado não pertence à conta de WhatsApp autorizada.')
  }
  if (expectedDigits && phone.display_phone_number?.replace(/\D/g, '') !== expectedDigits) {
    throw new Error('O número autorizado na Meta não corresponde ao WhatsApp desta unidade.')
  }
  return phone
}

export async function subscribeWhatsappApp(wabaId: string, accessToken: string) {
  return graphJson<{ success?: boolean }>(`${wabaId}/subscribed_apps`, accessToken, {
    method: 'POST', body: JSON.stringify({}),
  })
}

export async function getMetaWhatsappPhoneStatus(config: MetaWhatsappConfig) {
  return graphJson<{ id: string; display_phone_number?: string; status?: string; quality_rating?: string }>(
    `${config.phoneNumberId}?fields=id,display_phone_number,status,quality_rating`, config.accessToken,
  )
}

export async function openMetaServiceWindow(supabase: SupabaseClient, unitId: string, phone: string, inboundAt: Date) {
  const { error } = await supabase.from('meta_whatsapp_service_windows').upsert({
    unit_id: unitId,
    customer_phone: phone.replace(/\D/g, ''),
    last_inbound_at: inboundAt.toISOString(),
    expires_at: new Date(inboundAt.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'unit_id,customer_phone' })
  if (error) throw new Error(`Não foi possível registrar a janela de atendimento: ${error.message}`)
}

export async function assertMetaServiceWindow(supabase: SupabaseClient | null, unitId: string, phone: string) {
  if (!supabase) throw new Error('Envio oficial bloqueado: esta ação não é uma resposta a uma mensagem recebida.')
  const { data, error } = await supabase.from('meta_whatsapp_service_windows')
    .select('expires_at')
    .eq('unit_id', unitId)
    .eq('customer_phone', phone.replace(/\D/g, ''))
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()
  if (error) throw new Error(`Não foi possível validar a janela de atendimento: ${error.message}`)
  if (!data) throw new Error('Envio oficial bloqueado: o cliente precisa iniciar ou retomar a conversa no WhatsApp.')
}

async function graphRequest(config: MetaWhatsappConfig, path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${GRAPH_URL}/${path.replace(/^\/+/, '')}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${config.accessToken}`,
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new MetaWhatsappError(
      body?.error?.message ?? `Meta WhatsApp retornou status ${response.status}`,
      response.status,
    )
  }
  return response
}

export async function sendMetaWhatsappText(config: MetaWhatsappConfig, phone: string, text: string): Promise<void> {
  await graphRequest(config, `${config.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phone.replace(/\D/g, ''),
      type: 'text',
      text: { preview_url: false, body: text },
    }),
  })
}

async function uploadMedia(
  config: MetaWhatsappConfig,
  bytes: Uint8Array,
  mimeType: string,
  fileName: string,
): Promise<string> {
  const form = new FormData()
  form.append('messaging_product', 'whatsapp')
  form.append('type', mimeType)
  const copied = Uint8Array.from(bytes)
  form.append('file', new Blob([copied.buffer as ArrayBuffer], { type: mimeType }), fileName)
  const response = await graphRequest(config, `${config.phoneNumberId}/media`, { method: 'POST', body: form })
  const body = (await response.json()) as { id?: string }
  if (!body.id) throw new Error('A Meta não devolveu o identificador da mídia enviada.')
  return body.id
}

export async function sendMetaWhatsappAudio(
  config: MetaWhatsappConfig,
  phone: string,
  base64Audio: string,
  mimeType = 'audio/ogg',
): Promise<void> {
  const mediaId = await uploadMedia(config, Buffer.from(base64Audio, 'base64'), mimeType, 'resposta.ogg')
  await graphRequest(config, `${config.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: phone.replace(/\D/g, ''),
      type: 'audio',
      audio: { id: mediaId },
    }),
  })
}

export async function sendMetaWhatsappDocument(
  config: MetaWhatsappConfig,
  phone: string,
  link: string,
  fileName: string,
  caption: string,
): Promise<void> {
  await graphRequest(config, `${config.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: phone.replace(/\D/g, ''),
      type: 'document',
      document: { link, filename: fileName, caption },
    }),
  })
}

export async function downloadMetaWhatsappMedia(
  config: MetaWhatsappConfig,
  mediaId: string,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const metadataResponse = await graphRequest(config, mediaId)
  const metadata = (await metadataResponse.json()) as { url?: string; mime_type?: string }
  if (!metadata.url) throw new Error('A Meta não devolveu a URL da mídia recebida.')

  const mediaResponse = await fetch(metadata.url, {
    headers: { Authorization: `Bearer ${config.accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!mediaResponse.ok) throw new MetaWhatsappError('Falha ao baixar mídia recebida da Meta.', mediaResponse.status)
  return {
    bytes: new Uint8Array(await mediaResponse.arrayBuffer()),
    mimeType: metadata.mime_type || mediaResponse.headers.get('content-type') || 'application/octet-stream',
  }
}
