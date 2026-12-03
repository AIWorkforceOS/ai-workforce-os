import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { encryptMetaCredential, exchangeEmbeddedSignupCode, subscribeWhatsappApp, validateEmbeddedSignup } from '@/lib/meta-whatsapp'

type Body = { code?: string; wabaId?: string; phoneNumberId?: string }

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })
  const { data: unit } = await supabase.from('units').select('id, whatsapp_phone').eq('id', id).single()
  if (!unit) return NextResponse.json({ error: 'Unidade não encontrada.' }, { status: 404 })

  const body = (await request.json().catch(() => null)) as Body | null
  const code = body?.code?.trim()
  const wabaId = body?.wabaId?.trim()
  const phoneNumberId = body?.phoneNumberId?.trim()
  if (!code || !wabaId || !/^\d+$/.test(wabaId) || (phoneNumberId && !/^\d+$/.test(phoneNumberId))) {
    return NextResponse.json({ error: 'A autorização da Meta está incompleta. Tente conectar novamente.' }, { status: 400 })
  }

  try {
    const temporaryToken = await exchangeEmbeddedSignupCode(code)
    const phone = await validateEmbeddedSignup({
      temporaryToken,
      wabaId,
      phoneNumberId,
      expectedPhone: unit.whatsapp_phone,
    })
    await subscribeWhatsappApp(wabaId, temporaryToken)

    const service = createServiceClient()
    if (!service) throw new Error('Banco de dados não configurado no servidor.')
    const { error } = await service.from('units').update({
      whatsapp_connection_mode: 'official',
      meta_whatsapp_waba_id: wabaId,
      meta_whatsapp_phone_number_id: phone.id,
      meta_whatsapp_display_phone: phone.display_phone_number || null,
      meta_whatsapp_access_token_encrypted: encryptMetaCredential(temporaryToken),
      whatsapp_phone: phone.display_phone_number || null,
    }).eq('id', id)
    if (error) throw new Error(error.message)

    return NextResponse.json({
      ok: true,
      status: 'connected',
      phone: phone.display_phone_number || null,
      provider: 'meta_cloud',
      mode: 'inbound_only',
    })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Não foi possível concluir a conexão oficial.' },
      { status: 502 },
    )
  }
}
