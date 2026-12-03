'use client'

import { useEffect, useRef, useState } from 'react'
import { Card } from '@/components/ui/dashboard-ui'

type Status = 'open' | 'connecting' | 'close' | 'not_configured' | 'error' | 'loading'
type MetaSignupConfig = { appId: string; configId: string; graphVersion: string }

declare global {
  interface Window {
    FB?: {
      init: (options: Record<string, unknown>) => void
      login: (callback: (response: { authResponse?: { code?: string } }) => void, options: Record<string, unknown>) => void
    }
  }
}

const STATUS_LABEL: Record<Status, string> = {
  open: 'Conectado',
  connecting: 'Conectando...',
  close: 'Desconectado',
  not_configured: 'Sem configuração',
  error: 'Erro ao verificar status',
  loading: 'Verificando...',
}

const STATUS_STYLE: Record<Status, { bg: string; color: string }> = {
  open: { bg: 'rgba(34,197,94,0.12)', color: '#4ade80' },
  connecting: { bg: 'rgba(245,158,11,0.12)', color: '#fbbf24' },
  close: { bg: 'rgba(255,255,255,0.06)', color: '#94a3b8' },
  not_configured: { bg: 'rgba(255,255,255,0.06)', color: '#64748b' },
  error: { bg: 'rgba(239,68,68,0.12)', color: '#f87171' },
  loading: { bg: 'rgba(255,255,255,0.06)', color: '#64748b' },
}

export function WhatsAppConnection({
  unitId,
  agentType,
  label,
}: {
  unitId: string
  /** Qual funcionário está conectando este número (migration 051) — omitido, usa o número único compartilhado histórico da unidade. */
  agentType?: string
  /** Rótulo do funcionário exibido no card (ex.: "Ana · Recepcionista") — evita ambiguidade quando a unidade tem mais de um número. */
  label?: string
}) {
  const [status, setStatus] = useState<Status>('loading')
  const [qrCode, setQrCode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [provider, setProvider] = useState<'evolution' | 'meta_cloud'>('evolution')
  const [connectionMode, setConnectionMode] = useState<'economy' | 'official_requested' | 'official'>('economy')
  const [connectAttempted, setConnectAttempted] = useState(false)
  const [metaSignupConfig, setMetaSignupConfig] = useState<MetaSignupConfig | null>(null)
  // Achado real (2026-09-18): "conectado" no WhatsApp não significa que as
  // mensagens chegam até nós — o webhook (que avisa a gente de mensagem
  // nova) pode falhar em silêncio (ver ensureWebhookConfigured em
  // lib/evolution.ts). webhookOk===false é essa falha real confirmada pelo
  // servidor, não um erro nosso — por isso mostra aviso à parte do "Conectado".
  const [webhookOk, setWebhookOk] = useState<boolean | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const statusUrl = `/api/units/${unitId}/whatsapp/status${agentType ? `?agentType=${encodeURIComponent(agentType)}` : ''}`

  async function fetchStatus() {
    try {
      const res = await fetch(statusUrl)
      const data = await res.json()
      if (!res.ok) {
        setStatus('error')
        setError(data.error ?? 'Erro ao verificar status.')
        return data.status as Status
      }
      setStatus(data.status as Status)
      setProvider(data.provider === 'meta_cloud' ? 'meta_cloud' : 'evolution')
      if (['economy', 'official_requested', 'official'].includes(data.connectionMode)) {
        setConnectionMode(data.connectionMode)
      }
      setWebhookOk(typeof data.webhookOk === 'boolean' ? data.webhookOk : null)
      setError(null)
      return data.status as Status
    } catch {
      setStatus('error')
      setError('Não foi possível verificar o status.')
      return 'error'
    }
  }

  async function handleOfficialConnect() {
    setBusy(true)
    setError(null)
    try {
      const config = metaSignupConfig
      if (!config || !window.FB) throw new Error('A conexão segura da Meta ainda está carregando. Aguarde alguns segundos e tente novamente.')

      let signupData: { wabaId: string; phoneNumberId?: string } | null = null
      let resolveSignupData: ((data: { wabaId: string; phoneNumberId?: string }) => void) | null = null
      const signupDataPromise = new Promise<{ wabaId: string; phoneNumberId?: string }>((resolve) => {
        resolveSignupData = resolve
      })
      const sessionHandler = (event: MessageEvent) => {
        if (!['https://www.facebook.com', 'https://web.facebook.com'].includes(event.origin)) return
        try {
          const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
          const finished = data?.event === 'FINISH' || data?.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'
          if (data?.type === 'WA_EMBEDDED_SIGNUP' && finished && data?.data?.waba_id) {
            signupData = {
              wabaId: data.data.waba_id,
              ...(data.data.phone_number_id ? { phoneNumberId: data.data.phone_number_id } : {}),
            }
            resolveSignupData?.(signupData)
          }
        } catch { /* mensagens alheias ao Embedded Signup são ignoradas */ }
      }
      window.addEventListener('message', sessionHandler)

      window.FB.login((response) => {
        void (async () => {
          try {
            const code = response.authResponse?.code
            if (!code) throw new Error('A autorização não foi concluída na Meta.')
            const completedSignup = signupData || await Promise.race([
              signupDataPromise,
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
            ])
            if (!completedSignup) throw new Error('A Meta não devolveu os dados do número selecionado. Tente novamente.')
            const complete = await fetch(`/api/units/${unitId}/whatsapp/meta/complete`, {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ code, ...completedSignup }),
            })
            const result = await complete.json()
            if (!complete.ok) throw new Error(result.error || 'Não foi possível concluir a conexão oficial.')
            setProvider('meta_cloud')
            setConnectionMode('official')
            setStatus('open')
            setError(null)
          } catch (callbackError) {
            setError(callbackError instanceof Error ? callbackError.message : 'Não foi possível concluir a conexão oficial.')
          } finally {
            window.removeEventListener('message', sessionHandler)
            setBusy(false)
          }
        })()
      }, {
        config_id: config.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: { setup: {}, sessionInfoVersion: '3', featureType: 'whatsapp_business_app_onboarding' },
      })
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : 'Não foi possível iniciar a conexão oficial.')
      setBusy(false)
    }
  }

  useEffect(() => {
    fetchStatus()
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [unitId, agentType])

  useEffect(() => {
    let cancelled = false
    let timeout: ReturnType<typeof setTimeout> | null = null

    async function prepareMetaSignup() {
      try {
        const response = await fetch(`/api/units/${unitId}/whatsapp/meta/config`)
        const config = await response.json() as MetaSignupConfig & { error?: string }
        if (!response.ok) throw new Error(config.error || 'Conexão oficial indisponível.')

        if (!window.FB) {
          let script = document.getElementById('facebook-jssdk') as HTMLScriptElement | null
          if (!script) {
            script = document.createElement('script')
            script.id = 'facebook-jssdk'
            script.src = 'https://connect.facebook.net/pt_BR/sdk.js'
            script.async = true
            script.defer = true
            document.body.appendChild(script)
          }
          await new Promise<void>((resolve, reject) => {
            if (window.FB) return resolve()
            const loaded = () => { cleanup(); resolve() }
            const failed = () => { cleanup(); reject(new Error('Não foi possível carregar a conexão segura da Meta.')) }
            const cleanup = () => {
              script?.removeEventListener('load', loaded)
              script?.removeEventListener('error', failed)
              if (timeout) clearTimeout(timeout)
            }
            script?.addEventListener('load', loaded, { once: true })
            script?.addEventListener('error', failed, { once: true })
            timeout = setTimeout(() => {
              cleanup()
              reject(new Error('A conexão segura da Meta demorou demais para carregar. Recarregue a página.'))
            }, 15_000)
          })
        }

        if (!window.FB) throw new Error('A conexão segura da Meta não carregou. Recarregue a página.')
        window.FB.init({ appId: config.appId, autoLogAppEvents: true, xfbml: true, version: config.graphVersion })
        if (!cancelled) setMetaSignupConfig(config)
      } catch (prepareError) {
        if (!cancelled) setError(prepareError instanceof Error ? prepareError.message : 'Conexão oficial indisponível.')
      }
    }

    void prepareMetaSignup()
    return () => {
      cancelled = true
      if (timeout) clearTimeout(timeout)
    }
  }, [unitId])

  function startPolling() {
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = setInterval(async () => {
      const current = await fetchStatus()
      if (current === 'open') {
        setQrCode(null)
        if (pollRef.current) clearInterval(pollRef.current)
      }
    }, 3000)
  }

  async function handleConnect() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/units/${unitId}/whatsapp/connect`, {
        method: 'POST',
        headers: agentType ? { 'Content-Type': 'application/json' } : undefined,
        body: agentType ? JSON.stringify({ agentType }) : undefined,
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? 'Erro ao conectar.')
        setBusy(false)
        return
      }
      setQrCode(data.qrCode ?? null)
      setStatus('connecting')
      setConnectAttempted(true)
      startPolling()
    } catch {
      setError('Não foi possível iniciar a conexão.')
    }
    setBusy(false)
  }

  /**
   * Último recurso — pedido do Vinicius (2026-09-17): "Conectar" normal
   * pode ficar mostrando QR válido sem NUNCA completar o pareamento
   * (mesmo com o número funcionando normalmente no WhatsApp), porque a
   * instância na Evolution API em si pode estar numa sessão corrompida
   * que "Conectar" nunca recria automaticamente de propósito (ver
   * connectInstance em lib/evolution.ts). Apaga e recria a instância do
   * zero — perde qualquer sessão pareada de verdade, por isso pede
   * confirmação.
   */
  async function handleForceReconnect() {
    if (
      !window.confirm(
        'Isso apaga a conexão atual na Evolution API e cria uma nova do zero — só use se "Conectar" já mostrou o QR e escanear não funcionou. Continuar?',
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/units/${unitId}/whatsapp/force-reconnect`, {
        method: 'POST',
        headers: agentType ? { 'Content-Type': 'application/json' } : undefined,
        body: agentType ? JSON.stringify({ agentType }) : undefined,
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? 'Erro ao recriar a conexão.')
        setBusy(false)
        return
      }
      setQrCode(data.qrCode ?? null)
      setStatus('connecting')
      startPolling()
    } catch {
      setError('Não foi possível recriar a conexão.')
    }
    setBusy(false)
  }

  async function handleDisconnect() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/units/${unitId}/whatsapp/disconnect`, {
        method: 'POST',
        headers: agentType ? { 'Content-Type': 'application/json' } : undefined,
        body: agentType ? JSON.stringify({ agentType }) : undefined,
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? 'Erro ao desconectar.')
        setBusy(false)
        return
      }
      setQrCode(null)
      await fetchStatus()
    } catch {
      setError('Não foi possível desconectar.')
    }
    setBusy(false)
  }

  return (
    <Card className="flex w-full flex-col gap-4 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-white">{label ? `WhatsApp · ${label}` : 'WhatsApp compartilhado da unidade'}</h2>
          <p className="mt-1 text-sm text-slate-400">
            {provider === 'meta_cloud'
              ? 'Canal oficial da Meta: recebe mensagens e responde clientes. Campanhas, prospecção e modelos pagos ficam bloqueados.'
              : label
              ? `Conecte o número deste funcionário escaneando um QR code — igual ao WhatsApp Web. Use um número diferente do dos outros funcionários desta unidade.`
              : 'Conecte um único número da empresa. A triagem do Alizo direciona cada conversa ao funcionário digital responsável.'}
          </p>
        </div>
        <span className="rounded-full px-2.5 py-1 text-xs font-bold" style={STATUS_STYLE[status]}>
          {STATUS_LABEL[status]}
        </span>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      {status === 'open' && webhookOk === false && (
        <p className="rounded-xl px-3.5 py-2.5 text-sm text-amber-300" style={{ background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.3)' }}>
          Conectado, mas o aviso de mensagem nova não está configurado no servidor — mensagens recebidas podem não
          chegar até o funcionário digital. Fale com o suporte técnico.
        </p>
      )}

      {status === 'not_configured' && (
        <p className="text-sm text-slate-500">
          O serviço de WhatsApp ainda não está habilitado para esta unidade. Fale com a gente em
          suporte@alizo.com.br que habilitamos rapidinho.
        </p>
      )}

      {qrCode && (
        <div className="flex flex-col items-center gap-2 rounded-xl p-4" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <img
            src={qrCode.startsWith('data:') ? qrCode : `data:image/png;base64,${qrCode}`}
            alt="QR Code do WhatsApp"
            className="h-56 w-56 rounded-lg"
          />
          <p className="text-xs text-slate-500">Escaneie com o WhatsApp da unidade.</p>
        </div>
      )}

      <div className="flex gap-3">
        {(status !== 'open' || connectionMode === 'official_requested') && provider !== 'meta_cloud' && (
          <button
            onClick={handleOfficialConnect}
            disabled={busy || !metaSignupConfig}
            className="rounded-xl px-4 py-2 text-sm font-bold text-white transition-all hover:scale-[1.02] disabled:opacity-50"
            style={{ background: 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)' }}
          >
            {busy ? 'Abrindo Meta...' : metaSignupConfig ? 'Conectar WhatsApp oficial' : 'Preparando conexão oficial...'}
          </button>
        )}
        {status !== 'open' && status !== 'not_configured' && (
          <button
            onClick={handleConnect}
            disabled={busy}
            className="rounded-xl px-4 py-2 text-sm font-bold text-white transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50"
            style={{ background: 'linear-gradient(135deg, #06b6d4 0%, #4361ee 100%)', boxShadow: '0 4px 14px rgba(6,182,212,0.3)' }}
          >
            {busy ? 'Gerando QR Code...' : 'Usar conexão por QR (alternativa)'}
          </button>
        )}
        {connectAttempted && status !== 'open' && (
          <button
            onClick={handleForceReconnect}
            disabled={busy}
            title="Apaga e recria a conexão do zero na Evolution API — use se o QR já apareceu e escanear não funcionou."
            className="rounded-xl px-4 py-2 text-sm font-semibold text-amber-300 transition-colors hover:bg-white/5 disabled:opacity-50"
            style={{ border: '1px solid rgba(245,158,11,0.3)' }}
          >
            {busy ? 'Recriando...' : 'Recriar conexão do zero'}
          </button>
        )}
        {status === 'open' && connectionMode !== 'official_requested' && (
          <button
            onClick={handleDisconnect}
            disabled={busy}
            className="rounded-xl px-4 py-2 text-sm font-semibold text-slate-300 transition-colors hover:bg-white/5 disabled:opacity-50"
            style={{ border: '1px solid rgba(255,255,255,0.08)' }}
          >
            {busy ? 'Desconectando...' : 'Desconectar'}
          </button>
        )}
      </div>
    </Card>
  )
}
