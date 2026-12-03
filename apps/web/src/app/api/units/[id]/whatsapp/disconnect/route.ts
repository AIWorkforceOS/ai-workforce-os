import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { disconnectInstance, legacyWhatsappChannel } from '@/lib/evolution'
import type { Unit } from '@/lib/types'

/** Desconecta o único número compartilhado da unidade. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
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
    const { error } = await supabase.from('units').update({
      whatsapp_connection_mode: 'economy',
      meta_whatsapp_waba_id: null,
      meta_whatsapp_phone_number_id: null,
      meta_whatsapp_display_phone: null,
      meta_whatsapp_access_token_encrypted: null,
      whatsapp_phone: null,
    }).eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  const channel = legacyWhatsappChannel(supabase, unitRow)

  if (!channel) {
    return NextResponse.json({ error: 'Evolution API não configurada para esta unidade.' }, { status: 400 })
  }

  try {
    await disconnectInstance(channel.config)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao desconectar a instância.' },
      { status: 502 },
    )
  }
}
