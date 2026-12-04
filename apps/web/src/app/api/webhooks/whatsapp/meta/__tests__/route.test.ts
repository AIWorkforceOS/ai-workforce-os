import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeSupabase } from '@/lib/__tests__/fake-supabase'

function signedRequest(payload: unknown, secret: string): Request {
  const body = JSON.stringify(payload)
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
  return new Request('http://localhost/api/webhooks/whatsapp/meta', {
    method: 'POST',
    body,
    headers: { 'x-hub-signature-256': signature },
  })
}

afterEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
})

describe('webhook oficial da Meta', () => {
  it('confirma o challenge apenas com o token correto', async () => {
    vi.stubEnv('META_WHATSAPP_VERIFY_TOKEN', 'verify-secret')
    const { GET } = await import('../route')

    const ok = await GET(new Request('http://localhost/api/webhooks/whatsapp/meta?hub.mode=subscribe&hub.verify_token=verify-secret&hub.challenge=1234'))
    expect(ok.status).toBe(200)
    expect(await ok.text()).toBe('1234')

    const denied = await GET(new Request('http://localhost/api/webhooks/whatsapp/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1234'))
    expect(denied.status).toBe(403)
  })

  it('recusa payload sem assinatura da Meta antes de acessar o banco', async () => {
    vi.stubEnv('META_WHATSAPP_APP_SECRET', 'app-secret')
    const { POST } = await import('../route')
    const response = await POST(new Request('http://localhost/api/webhooks/whatsapp/meta', {
      method: 'POST',
      body: JSON.stringify({ entry: [] }),
    }))
    expect(response.status).toBe(401)
  })

  it('pausa a REC quando um humano responde pelo WhatsApp Business no modo oficial', async () => {
    const secret = 'app-secret'
    vi.stubEnv('META_WHATSAPP_APP_SECRET', secret)
    const { supabase, db } = createFakeSupabase({
      units: [{
        id: 'unit-1',
        org_id: 'org-1',
        name: 'Matriz',
        meta_whatsapp_phone_number_id: 'phone-number-1',
        whatsapp_connection_mode: 'official',
      }],
      customers: [{
        id: 'customer-1',
        org_id: 'org-1',
        unit_id: 'unit-1',
        name: 'Cliente Teste',
        phone: '5521999999999',
        email: null,
      }],
    })
    vi.doMock('@/lib/supabase/service', () => ({ createServiceClient: () => supabase }))

    const { POST } = await import('../route')
    const response = await POST(signedRequest({
      entry: [{
        changes: [{
          field: 'smb_message_echoes',
          value: {
            metadata: { phone_number_id: 'phone-number-1' },
            message_echoes: [{
              id: 'human-message-1',
              to: '5521999999999',
              timestamp: '1796371200',
              type: 'text',
              text: { body: 'Olá, agora eu continuo o atendimento por aqui.' },
            }],
          },
        }],
      }],
    }, secret))

    expect(response.status).toBe(200)
    expect((db.customer_messages ?? [])).toEqual(expect.arrayContaining([
      expect.objectContaining({
        customer_id: 'customer-1',
        direction: 'outbound',
        content: 'Olá, agora eu continuo o atendimento por aqui.',
      }),
    ]))
    expect((db.system_events ?? [])).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event_type: 'human_operator_message',
        unit_id: 'unit-1',
        metadata: { contact_id: 'customer-1' },
      }),
    ]))
  })
})
