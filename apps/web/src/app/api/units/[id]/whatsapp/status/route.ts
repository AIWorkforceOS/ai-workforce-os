import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { ensureWebhookConfigured, getInstanceStatus, legacyWhatsappChannel, syncWhatsappPhoneIfConnected } from '@/lib/evolution'
import type { Unit } from '@/lib/types'
import { getMetaWhatsappConfig, getMetaWhatsappPhoneStatus } from '@/lib/meta-whatsapp'

/** Consulta o único número compartilhado da unidade. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })
  }

  const { data: unit } = await supabase.from('units').select('*').eq('id', id).single()
  if (!unit) {
    return NextResponse.json({ error: 'Unidade não encontrada.' }, { status: 404 })
  }
  const unitRow = unit as Unit

  if (unitRow.whatsapp_connection_mode === 'official') {
    const configured = Boolean(
      (unitRow.meta_whatsapp_access_token_encrypted || process.env.META_WHATSAPP_ACCESS_TOKEN || process.env.META_SYSTEM_USER_TOKEN) &&
      unitRow.meta_whatsapp_waba_id &&
      unitRow.meta_whatsapp_phone_number_id,
    )
    if (!configured) return NextResponse.json({ status: 'not_configured', provider: 'meta_cloud', connectionMode: unitRow.whatsapp_connection_mode })
    try {
      const config = getMetaWhatsappConfig(unitRow)
      if (!config) return NextResponse.json({ status: 'not_configured', provider: 'meta_cloud' })
      const phone = await getMetaWhatsappPhoneStatus(config)
      return NextResponse.json({
        status: phone.status === 'CONNECTED' ? 'open' : 'connecting',
        provider: 'meta_cloud', phone: phone.display_phone_number || unitRow.meta_whatsapp_display_phone,
        qualityRating: phone.quality_rating || null, mode: 'inbound_only', webhookOk: true,
        connectionMode: unitRow.whatsapp_connection_mode,
      })
    } catch (error) {
      return NextResponse.json({
        status: 'error', provider: 'meta_cloud', connectionMode: unitRow.whatsapp_connection_mode,
        error: error instanceof Error ? error.message : 'Não foi possível validar o número oficial.',
      }, { status: 502 })
    }
  }

  const channel = legacyWhatsappChannel(supabase, unitRow)

  if (!channel) {
    return NextResponse.json({ status: 'not_configured' })
  }

  try {
    const status = await getInstanceStatus(channel.config)
    let webhookOk: boolean | null = null
    if (status === 'open') {
      await syncWhatsappPhoneIfConnected(supabase, unitRow, channel)
      webhookOk = await ensureWebhookConfigured(channel.config, { supabase, orgId: unitRow.org_id, unitId: unitRow.id })
    }
    return NextResponse.json({ status, webhookOk, provider: 'evolution', connectionMode: unitRow.whatsapp_connection_mode })
  } catch (error) {
    return NextResponse.json(
      { status: 'error', error: error instanceof Error ? error.message : 'Erro desconhecido' },
      { status: 502 },
    )
  }
}
