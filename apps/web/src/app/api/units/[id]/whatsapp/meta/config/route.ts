import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })
  const { data: unit } = await supabase.from('units').select('id').eq('id', id).single()
  if (!unit) return NextResponse.json({ error: 'Unidade não encontrada.' }, { status: 404 })

  const appId = process.env.META_APP_ID?.trim()
  const configId = process.env.META_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID?.trim()
  if (!appId || !configId) {
    return NextResponse.json(
      { error: 'A conexão oficial ainda não foi habilitada pela Alizo.' },
      { status: 503 },
    )
  }
  return NextResponse.json({ appId, configId, graphVersion: process.env.META_GRAPH_API_VERSION || 'v27.0' })
}
