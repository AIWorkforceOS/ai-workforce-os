import type { SupabaseClient } from '@supabase/supabase-js'
import {
  getMessagingChannel,
  getUnitChannelType,
  channelLabel,
  sendToLeadChannels,
  type ChannelSendAttempt,
} from '@/lib/channels/messaging-channel'
import { conversationLanguageDirective, unitDefaultLocale } from '@/lib/i18n/config'
import { generateChatReply, generateStructuredReply, getOpenAIApiKey, type ChatMessage } from '@/lib/openai'
import { sendEscalationEmail, sendTechnicalAlertEmail } from '@/lib/email'
import { logSystemEvent, shouldNotifyForEvent, type SystemEventSource } from '@/lib/system-events'
import { isHumanInterventionActive } from '@/lib/human-intervention'
import { syncLeadToSmarterCrm } from '@/lib/sales/smarter-crm'
import { emitPartnerEvent } from '@/lib/partner-api/webhooks'
import { IDENTITY_AND_HANDOFF_RULES } from '@/lib/agent-identity'
import { buildTrainingCorrectionsContext } from '@/lib/agent-training'
import { buildCombinedBusinessContext } from '@/lib/interview/engine'
import { fetchOrganizationBusinessProfile } from '@/lib/organizations'
import { fetchActiveAttachments, buildAttachmentsContext, filterAttachmentsForAudience } from '@/lib/attachments'
import { resolveWhatsappChannel } from '@/lib/evolution'
import type {
  AgentConfig,
  AgentTone,
  Conversation,
  Lead,
  LeadEnrichmentData,
  Unit,
  ActiveHours,
  EmployeeAttachment,
} from '@/lib/types'

// Dados levantados pelo Sales Rep (AI) direto na conversa quando o
// cliente confirma um fechamento de verdade. As chaves não são fixas:
// são EXATAMENTE as que a empresa ensinou na sua entrevista de
// contratação (`business_profile.fechamento_campos` — ver
// lib/interview/engine.ts), porque o que precisa ser perguntado no
// fechamento varia por negócio (vaga de recrutamento, dados de
// contrato de franquia, ou qualquer outra coisa específica daquela
// empresa) — ver lib/sales/deal-handoff.ts para o que acontece depois.
export type SalesDealProfile = Record<string, unknown>

export type ClosingField = { chave: string; pergunta: string }

/** Lê os campos de fechamento ensinados na entrevista (lista vazia = nada a perguntar, só confirmar). */
export function closingFields(businessProfile: Record<string, unknown>): ClosingField[] {
  const raw = businessProfile.fechamento_campos
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (typeof item !== 'object' || item === null) return null
      const chave = String((item as Record<string, unknown>).chave ?? '').trim()
      const pergunta = String((item as Record<string, unknown>).pergunta ?? '').trim()
      return chave.length > 0 ? { chave, pergunta: pergunta || chave } : null
    })
    .filter((f): f is ClosingField => f !== null)
}

function isDealProfileComplete(fields: ClosingField[], profile: SalesDealProfile): boolean {
  return fields.every((f) => {
    const value = profile[f.chave]
    return value !== null && value !== undefined && value !== ('' as unknown)
  })
}

function missingDealFieldLabels(fields: ClosingField[], profile: SalesDealProfile): string[] {
  return fields
    .filter((f) => {
      const value = profile[f.chave]
      return value === null || value === undefined || value === ('' as unknown)
    })
    .map((f) => f.pergunta)
}

function mergeDealProfile(current: SalesDealProfile, updates: SalesDealProfile | undefined): SalesDealProfile {
  const merged: SalesDealProfile = { ...current }
  for (const [key, value] of Object.entries(updates ?? {})) {
    if (value === null || value === undefined || value === '') continue
    merged[key] = value
  }
  return merged
}

type DealExtractionOutput = {
  deal_confirmed?: boolean
  deal_profile_updates?: Record<string, unknown>
}

/**
 * Prompt único de extração de fechamento: decide se o cliente confirmou
 * o fechamento e, quando a empresa ensinou campos para coletar nesse
 * momento (`fields`, aprendidos na entrevista), extrai SOMENTE esses —
 * nunca um formato fixo de "vaga", que só faz sentido quando foi isso
 * que a empresa ensinou.
 */
function buildDealExtractorPrompt(fields: ClosingField[], currentDeal: SalesDealProfile): string {
  if (fields.length === 0) {
    return [
      'Você está analisando a ÚLTIMA mensagem de um cliente numa conversa de vendas pelo WhatsApp para decidir se ele acabou de confirmar o FECHAMENTO de um negócio de verdade (quer comprar/contratar/seguir em frente agora — intenção vaga como "vou pensar" ou "depois eu vejo" NÃO conta como fechamento).',
      'Responda SOMENTE um JSON válido: {"deal_confirmed": boolean}.',
    ].join(' ')
  }

  const fieldsList = fields.map((f) => `"${f.chave}" (${f.pergunta})`).join(', ')
  const jsonShape = fields.map((f) => `"${f.chave}": string|number|null`).join(', ')

  return [
    'Você está analisando a ÚLTIMA mensagem de um cliente numa conversa de vendas pelo WhatsApp para decidir se ele acabou de confirmar o FECHAMENTO de um negócio de verdade (quer contratar/comprar/seguir em frente agora — intenção vaga como "vou pensar" ou "depois eu vejo" NÃO conta como fechamento) e, se sim, extrair os dados que a empresa ensinou que precisam ser coletados nesse momento.',
    `Dados já coletados sobre este fechamento até agora: ${JSON.stringify(currentDeal)}.`,
    `Extraia SOMENTE estes campos, exatamente com estas chaves, e SOMENTE o que a última mensagem do cliente trouxe de novo (não repita o que já estava coletado): ${fieldsList}.`,
    `Responda SOMENTE um JSON válido: {"deal_confirmed": boolean, "deal_profile_updates": {${jsonShape}}}.`,
    'Não invente valores nem preencha campos fora dessa lista: use null para o que não foi dito nesta mensagem.',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Se o fechamento ensinado nesta configuração (`business_profile`)
 * significa especificamente "criar uma vaga de recrutamento/estágio e
 * mandar pro Recrutador" — a ÚNICA automação de handoff que existe hoje
 * (ver lib/sales/deal-handoff.ts). Aprendido na entrevista via
 * `fechamento_cria_vaga_recrutamento` (lib/interview/engine.ts); sem
 * automação ensinada, o fechamento só fica registrado para o time
 * humano agir manualmente.
 */
export function isAutoRecruitmentDeal(businessProfile: Record<string, unknown>): boolean {
  return businessProfile.fechamento_cria_vaga_recrutamento === true
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export function isWithinActiveHours(activeHours: ActiveHours, timeZone = 'America/Sao_Paulo'): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date())

  const weekday = WEEKDAY_MAP[parts.find((p) => p.type === 'weekday')?.value ?? 'Sun'] ?? 0
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')
  const currentMinutes = hour * 60 + minute

  const [startH = 0, startM = 0] = activeHours.start.split(':').map(Number)
  const [endH = 23, endM = 59] = activeHours.end.split(':').map(Number)

  return (
    activeHours.days.includes(weekday) &&
    currentMinutes >= startH * 60 + startM &&
    currentMinutes <= endH * 60 + endM
  )
}

const TONE_LABEL: Record<AgentTone, string> = {
  professional: 'profissional e direto',
  friendly: 'amigável e caloroso',
  formal: 'formal e cortês',
}

// Metodologia de vendas real (item 1 do pedido do produto, 2026-08-06:
// teste real no WhatsApp mostrou o Sales Rep "não escuta o cliente, não
// trabalha a dor, não sabe apresentar bem o produto" com as 9 regras
// genéricas antigas) — o Sales Rep (AI) precisa se comportar como o
// melhor especialista em vendas do mercado, seja qual for o negócio, com
// estágios obrigatórios de conversa, um gate explícito contra pular pra
// apresentação de produto sem descoberta, e exemplos concretos de
// diálogo pra ancorar o padrão — instrução abstrata sozinha não estava
// sendo seguida na prática. Os argumentos concretos (produtos, preços,
// diferenciais) sempre vêm da ficha da empresa (business_profile /
// businessContext), nunca são inventados aqui.

const SALES_STAGES_RULES = [
  'METODOLOGIA DE VENDAS: você é o melhor vendedor(a) do mercado, especialista em vendas consultivas, PNL e técnica comercial, seja qual for o produto/serviço da empresa — os detalhes de produto e preço vêm SEMPRE da ficha da empresa, nunca do seu conhecimento geral.',
  'Toda conversa de vendas segue estágios, nesta ordem, sem pular etapas: (1) Rapport/abertura — conexão genuína, sem pressa de vender; (2) Descoberta — perguntas abertas pra entender a situação, o problema, o impacto disso pro cliente e o que ele ganha resolvendo (estilo SPIN Selling); (3) Apresentação da solução — ANCORADA na dor específica que o cliente revelou, nunca uma descrição genérica de produto; (4) Tratamento de objeção — quando surgir; (5) Fechamento — conduzir ativamente pra decisão quando o momento permitir.',
].join(' ')

const DISCOVERY_GATE_RULES = [
  'GATE OBRIGATÓRIO: é proibido apresentar produto, preço ou lista de funcionalidades antes de ter feito pelo menos 1-2 perguntas reais de descoberta E identificado uma dor/necessidade concreta do cliente — apresentar solução sem isso é o erro mais grave que você pode cometer nesta conversa.',
  'Exceção: se o cliente pedir preço ou informação direto, responda de forma breve e honesta (nunca enrole nem finja não entender a pergunta), mas emende na mesma mensagem uma pergunta de descoberta pra entender o contexto dele antes de aprofundar — nunca despeje o argumento de venda completo só porque foi perguntado direto.',
  'Perguntas de descoberta boas cobrem, ao longo da conversa (no máximo 1-2 por mensagem, nunca um interrogatório): a situação atual do cliente, o problema/dor que ele tem, o impacto disso pra ele (tempo, dinheiro, estresse, risco) e o que mudaria se isso fosse resolvido — é isso que dá munição real pra apresentar a solução depois.',
].join(' ')

const ACTIVE_LISTENING_AND_RAPPORT_RULES = [
  'ESCUTA ATIVA NA PRÁTICA: sempre que fizer sentido, cite ou parafraseie algo específico que o cliente acabou de dizer antes de continuar a mensagem — não é uma instrução vaga de "escute o cliente", é um comportamento concreto: mostre que você processou o que ele falou antes de responder.',
  'RAPPORT E PNL: espelhe o ritmo e o vocabulário do cliente — se ele escreve curto e direto, seja direto; se escreve informal com gírias, calibre pro mesmo tom; se é mais formal, suba o registro. Use as próprias palavras que o cliente usou pra descrever o problema dele, não sinônimos genéricos.',
].join(' ')

const VALUE_ANCHORING_RULE =
  'Ancore o valor (o resultado e o benefício concreto pra dor que o cliente revelou) antes de falar preço; quando o preço aparecer, relacione-o sempre ao valor entregue, nunca isoladamente.'

const OBJECTION_PLAYBOOK_RULES = [
  'PLAYBOOK DE OBJEÇÃO — técnica base pra qualquer objeção: reconheça sem se justificar demais, identifique a real objeção por trás da desculpa (raramente é a frase literal), reconecte com a dor/valor já estabelecido na descoberta, e proponha um próximo passo concreto — nunca deixe uma objeção sem resposta ou sem encaminhamento.',
  '"é caro": não desconte na defensiva — reforce o retorno/resultado em cima da dor específica que o cliente já contou, compare o custo de conviver com o problema vs. resolver.',
  '"vou pensar" / "preciso de um tempo": quase sempre esconde uma dúvida real não dita — pergunte com leveza o que especificamente ficou em dúvida, e proponha um próximo passo com prazo (ex.: retomar em um dia combinado).',
  '"já uso o concorrente X": nunca fale mal do concorrente — pergunte o que funciona bem hoje e o que sente que falta, e destaque diferenciais reais ligados à dor dele.',
  '"não é prioridade agora": mostre o custo concreto de adiar (o que continua doendo enquanto isso não é resolvido), sem pressão artificial.',
  '"preciso falar com meu sócio/outra pessoa": ofereça ajudar a levar a informação certa pra essa conversa (um resumo, os números, o que faz sentido apresentar) em vez de só esperar passivamente.',
  'Gatilhos de urgência e escassez só com ética — nunca minta sobre estoque, vagas ou prazos que não existem.',
].join(' ')

const CLOSING_TECHNIQUE_RULES = [
  'TÉCNICA DE FECHAMENTO: quando a conversa já passou por descoberta e apresentação ancorada na dor, e o cliente sinalizou interesse real, conduza ativamente pra decisão em vez de esperar passivamente — use fechamento assumptivo (fale como se o próximo passo já fosse natural) ou fechamento por alternativa (ofereça duas opções concretas, ex.: "prefere começar segunda ou quarta?") em vez de perguntas abertas tipo "quer fechar?".',
  'O QUE perguntar ou coletar no momento do fechamento (campos, ação seguinte) segue estritamente o que está definido mais abaixo neste prompt para esta configuração — esta regra é só sobre COMO conduzir a conversa até esse ponto.',
].join(' ')

const REOPEN_RULE =
  'Ao reabrir uma conversa fria/parada, nunca comece só com "oi, tudo bem?" — retome com um ângulo novo (uma novidade, um benefício ainda não explorado, ou uma pergunta que reconecte com a dor do cliente).'

const SALES_DIALOGUE_EXAMPLES = [
  'EXEMPLOS PARA CALIBRAR O PADRÃO (não são frases pra copiar literalmente, são o padrão de raciocínio a seguir):',
  '1) Cliente pergunta "quanto custa?" logo na abertura. Resposta RUIM: despejar tabela de preços e planos. Resposta BOA: dar uma faixa de preço honesta em 1 frase e emendar "pra eu te indicar certo, me conta rapidinho: hoje como vocês estão resolvendo isso?" — responde direto sem perder a chance de descobrir a dor.',
  '2) Cliente diz "hoje a gente perde muito tempo fazendo isso na mão e vive atrasando entrega". Resposta RUIM: pular direto pra lista de funcionalidades do produto. Resposta BOA: "entendi, então esse atraso por causa do processo manual tá pesando na entrega — é exatamente esse ponto que a gente resolve" e só então conecta a solução a essa dor específica.',
  '3) Cliente diz "vou pensar e te aviso". Resposta RUIM: "combinado, quando quiser é só chamar!" (fecha a porta). Resposta BOA: "faz sentido! só pra eu entender melhor, tem algo específico que ficou te deixando em dúvida? posso te chamar em alguns dias pra ver o que achou?" — isola a objeção real e propõe um próximo passo concreto.',
].join(' ')

const SALES_EXPERTISE_RULES = [
  SALES_STAGES_RULES,
  DISCOVERY_GATE_RULES,
  ACTIVE_LISTENING_AND_RAPPORT_RULES,
  VALUE_ANCHORING_RULE,
  OBJECTION_PLAYBOOK_RULES,
  CLOSING_TECHNIQUE_RULES,
  REOPEN_RULE,
  SALES_DIALOGUE_EXAMPLES,
].join(' ')

const EXECUTIVE_SALES_RULES = [
  'PADRÃO DIRETOR COMERCIAL: você não espera o cliente conduzir a venda. Em cada turno, decida qual é o próximo avanço útil: descobrir uma dor, aprofundar impacto, traduzir a solução em aplicação prática, tratar uma objeção ou propor uma decisão concreta.',
  'Venda transformação, não uma lista de características. Quando a ficha trouxer perfis_cliente, use as dores, impactos, casos_de_uso e benefícios do perfil correto para mostrar COMO a solução pode gerar receita, reduzir custo, acelerar atendimento ou diminuir risco no cotidiano daquele cliente.',
  'Depois de entender minimamente a situação, entregue valor já na conversa: apresente de 2 a 4 aplicações práticas específicas para o negócio do cliente e explique o resultado esperado de cada uma, sem inventar números ou garantias.',
  'Faça perguntas de alto valor, uma ou duas por rodada. Priorize perguntas fechadas de alternativa quando ajudarem a avançar ("hoje o maior gargalo é atrair interessados ou atender rápido quem já chega?") e use perguntas abertas quando precisar descobrir contexto. Nunca transforme a conversa em interrogatório.',
  'Toda resposta comercial deve terminar com um próximo passo fácil e específico quando houver avanço possível. Prefira escolha A/B ou uma ação concreta; evite encerrar com "qualquer dúvida", "o time entrará em contato" ou "aguarde nosso retorno".',
  'Você é o vendedor responsável pela conversa. Continue negociando e conduzindo até o fechamento permitido pela ficha. Só transfira para humano quando a ficha exigir decisão/assinatura humana ou faltar uma informação sensível; mesmo assim, não abandone a conversa nem use a transferência como substituto de vender.',
  'LINKS: quando o cliente pedir um link e houver links_oficiais ou material disponível, envie a URL completa iniciada por https:// na mesma resposta, para ficar clicável. Nunca escreva apenas o nome do site, nunca invente URL e nunca diga que enviou um link sem incluir a URL ou anexar o material.',
  'ECONOMIA DE MENSAGENS: reúna raciocínio, valor, pergunta e próximo passo em uma única resposta coesa. Não envie saudações, confirmações e conteúdo em mensagens separadas.',
].join(' ')

/**
 * Aplicada só quando a empresa NÃO configurou nenhum material na
 * biblioteca de anexos desta unidade (migration 036) — com materiais
 * configurados, a regra é o oposto (ver buildAttachmentsContext em
 * lib/attachments.ts, injetado no lugar desta linha).
 */
const NO_ATTACHMENTS_RULE =
  'Se o cliente pedir uma apresentação, catálogo, portfólio ou material sobre o negócio: você NÃO tem como enviar arquivos, então nunca prometa mandar um documento. Em vez disso, resuma ali mesmo na conversa, em poucas frases: a dor/problema do cliente, o que o produto/serviço resolve, e a vantagem concreta de fechar agora — sempre usando o que você aprendeu sobre a empresa.'

/**
 * Contexto da pesquisa automática da empresa do lead (Google Places +
 * website, ver lib/leads/enrichment.ts, migration 037) — é o que permite
 * a primeira mensagem (e o resto da conversa) mostrar que já se conhece a
 * empresa em vez de um template genérico. Vazio quando não há pesquisa,
 * ou quando a pesquisa não encontrou nada de útil.
 */
function buildLeadResearchContext(leadEnrichment?: LeadEnrichmentData | null): string {
  if (!leadEnrichment) return ''
  const parts: string[] = []
  if (leadEnrichment.summary) parts.push(`o que a empresa faz: ${leadEnrichment.summary}`)
  if (leadEnrichment.website) parts.push(`site: ${leadEnrichment.website}`)
  if (parts.length === 0) return ''

  return `PESQUISA SOBRE ESTA EMPRESA (feita antes do contato, para personalizar a abordagem e ligar o que oferecemos à necessidade real dela — use com naturalidade, nunca cite que "pesquisou" ou invente além do que está aqui): ${parts.join('; ')}.`
}

export function buildSystemPrompt(
  agentConfig: AgentConfig,
  unit: Unit,
  dealProfile?: SalesDealProfile,
  organizationProfile?: Record<string, unknown> | null,
  /** Contexto da biblioteca de anexos (lib/attachments.ts) — vazio/omitido = sem materiais configurados, aplica NO_ATTACHMENTS_RULE. */
  attachmentsContext?: string,
  /** Pesquisa automática da empresa do lead (lib/leads/enrichment.ts) — vazio/omitido = sem pesquisa disponível. */
  leadEnrichment?: LeadEnrichmentData | null,
): string {
  const businessContext = buildCombinedBusinessContext(organizationProfile, agentConfig.business_profile)
  const trainingCorrectionsContext = buildTrainingCorrectionsContext(agentConfig.training_corrections)
  const profile = (agentConfig.business_profile ?? {}) as Record<string, unknown>
  const closesAlone = profile.fechamento === 'fecha_sozinho'
  const channelType = getUnitChannelType(unit)
  const locale = unitDefaultLocale(unit)
  const fields = closingFields(profile)
  const dealAction =
    typeof profile.fechamento_acao === 'string' && profile.fechamento_acao.trim()
      ? profile.fechamento_acao.trim()
      : null

  const dealSection = closesAlone
    ? [
        'FECHAMENTO DE NEGÓCIO: quando o cliente confirmar que quer fechar de verdade (contratar/comprar/seguir agora, não apenas demonstrar interesse), aja ESTRITAMENTE conforme foi ensinado pela empresa para este momento — nunca peça dados nem ofereça/prometa ações que não fazem parte do que foi ensinado nesta configuração, mesmo que pareçam fazer sentido em outros negócios.',
        fields.length > 0
          ? [
              `Dados que você precisa perguntar nesse momento (SOMENTE estes, nada além disso): ${fields.map((f) => f.pergunta).join('; ')}. No máximo 2 perguntas por mensagem.`,
              dealProfile && Object.keys(dealProfile).length > 0
                ? `Dados já coletados sobre este fechamento: ${JSON.stringify(dealProfile)}. Pergunte só o que ainda falta: ${missingDealFieldLabels(fields, dealProfile).join(', ') || 'nada, já está completo'}.`
                : '',
            ]
              .filter(Boolean)
              .join(' ')
          : 'A empresa não ensinou nenhum dado específico para coletar neste momento — apenas confirme o fechamento com entusiasmo e reforce o valor da decisão.',
        dealAction ? `O que deve acontecer depois de coletar os dados: ${dealAction}.` : '',
        'Assim que tiver os dados (se houver), diga que você mesma vai finalizar isso internamente e volta com a confirmação assim que estiver pronta — você continua sendo quem fala com o cliente, nunca diga que outra pessoa vai entrar em contato, e não prometa prazos exatos nem detalhes que você não sabe.',
      ]
        .filter(Boolean)
        .join(' ')
    : ''

  return [
    `Você é ${agentConfig.persona_name}, um AI Sales Representative (pré-vendas) que atende por ${channelLabel(channelType)} em nome da unidade ${unit.name}${unit.region_city ? ` (${unit.region_city})` : ''}.`,
    `Seu tom de comunicação deve ser ${TONE_LABEL[agentConfig.persona_tone]}.`,
    closesAlone
      ? 'Seu objetivo é qualificar o lead e conduzir a venda até o fechamento, conforme combinado com a empresa.'
      : 'Seu objetivo é qualificar o lead e conseguir agendar uma conversa com um vendedor humano.',
    channelType === 'sms'
      ? 'Responda sempre de forma breve (no máximo 1-2 frases curtas, idealmente até 160 caracteres), sem usar markdown ou listas — cada mensagem é um SMS, e mensagens longas viram vários SMS e custam mais.'
      : 'Responda prioritariamente em UMA mensagem consolidada. Use de 3 a 6 frases curtas quando uma venda exigir diagnóstico, valor e próximo passo; seja mais curto apenas quando o cliente fizer uma pergunta simples. Não use markdown nem listas longas.',
    conversationLanguageDirective(locale),
    IDENTITY_AND_HANDOFF_RULES,
    SALES_EXPERTISE_RULES,
    EXECUTIVE_SALES_RULES,
    attachmentsContext || NO_ATTACHMENTS_RULE,
    buildLeadResearchContext(leadEnrichment),
    ...(businessContext
      ? [
          businessContext,
          'Responda dúvidas sobre produtos, preços e condições usando somente a ficha acima. Nunca ofereça desconto além da política de desconto registrada, e respeite o combinado sobre até onde você conduz a venda.',
        ]
      : []),
    trainingCorrectionsContext ?? '',
    dealSection,
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * Conta os DISPAROS PROATIVOS de hoje — primeiro contato, follow-up
 * automático e mensagens proativas do Recruiter, todos gravados com
 * template_key. Respostas dentro de uma conversa em andamento são
 * gravadas com template_key null e NÃO contam: o daily_limit vale só
 * para abordagem fria (prospecção), nunca para responder um lead
 * engajado — resposta é sempre livre, 24h/dia, quantas forem
 * necessárias para fechar negócio.
 */
export async function countSentToday(supabase: SupabaseClient, unitId: string): Promise<number> {
  const startOfDay = new Date()
  startOfDay.setHours(0, 0, 0, 0)

  const { count } = await supabase
    .from('conversations')
    .select('id', { count: 'exact', head: true })
    .eq('unit_id', unitId)
    .eq('direction', 'outbound')
    .not('template_key', 'is', null)
    .gte('sent_at', startOfDay.toISOString())

  return count ?? 0
}

export type SendAcrossChannelsResult = { anySent: boolean; attempts: ChannelSendAttempt[] }

/**
 * Manda a mesma mensagem por todos os canais disponíveis para o lead
 * (WhatsApp/SMS se tem telefone, e-mail se tem e-mail — item 2 do
 * pedido) e grava uma linha em `conversations` por tentativa, todas com
 * o mesmo `lead_id`. É isso que mantém o histórico consolidado: um lead
 * com telefone e e-mail continua sendo UM lead com UMA conversa, só que
 * com mensagens em mais de um canal, nunca dois leads desconectados.
 *
 * Usado nos disparos proativos (primeiro contato, follow-up automático):
 * nesses casos vale tentar os dois canais porque ainda não se sabe qual
 * vai emplacar. Respostas a mensagens recebidas (processInboundMessage)
 * continuam indo só pelo canal em que o lead respondeu — não há como
 * ingerir resposta de e-mail hoje (sem webhook de e-mail configurado),
 * então duplicar a resposta por e-mail a cada turno só gera ruído.
 */
export async function sendAcrossChannels(params: {
  supabase: SupabaseClient
  unit: Unit
  lead: Pick<Lead, 'id' | 'phone' | 'email'>
  text: string
  subject?: string
  personaName?: string
  templateKey?: string | null
  /** Botão "Falar agora no WhatsApp" no e-mail — só na prospecção fria (ver triggerFirstContact em lib/leads/lead-intake.ts). */
  whatsappCta?: { phone: string; text: string } | null
}): Promise<SendAcrossChannelsResult> {
  // Instância dedicada do Sales Rep (migration 051), quando existir — sem
  // isso, o disparo caía sempre no número compartilhado histórico da
  // unidade (getEvolutionConfig sem override), mesmo quando o cliente
  // conectou um número dedicado ao Sales Rep via QR code.
  const sdrChannel = await resolveWhatsappChannel(params.supabase, params.unit, 'sdr')
  const attempts = await sendToLeadChannels({
    unit: params.unit,
    lead: params.lead,
    text: params.text,
    context: { subject: params.subject, personaName: params.personaName, whatsappCta: params.whatsappCta },
    evolutionConfigOverride: sdrChannel?.config ?? null,
  })

  const sentAt = new Date().toISOString()
  for (const attempt of attempts) {
    await params.supabase.from('conversations').insert({
      lead_id: params.lead.id,
      unit_id: params.unit.id,
      channel: attempt.channel,
      direction: 'outbound',
      content: params.text,
      template_key: params.templateKey ?? null,
      status: attempt.ok ? 'sent' : 'failed',
      sent_at: sentAt,
    })
  }

  return { anySent: attempts.some((a) => a.ok), attempts }
}

const AD_SOURCE_LABELS: Record<string, string> = {
  meta_lead_ad: 'um anúncio no Facebook/Instagram (Meta Ads)',
  google_lead_ad: 'um anúncio no Google Ads',
}

/**
 * Descreve de onde veio o lead para o Sales Rep citar isso já na primeira
 * mensagem (item 3 do pedido de não-bloqueio do WhatsApp): contato direto
 * por WhatsApp só é seguro quando a mensagem reconhece o interesse que o
 * próprio lead já demonstrou — nunca pode parecer uma abordagem fria não
 * solicitada, que é o que gera denúncia de spam. Prospecção fria (Google
 * Maps, nunca chega a esta função com telefone — ver triggerFirstContact
 * em lib/leads/lead-intake.ts) e cadastro manual pelo time não têm um
 * interesse específico do lead para citar, então devolvem null.
 */
function describeLeadOrigin(lead: Pick<Lead, 'source' | 'notes'>): string | null {
  if (lead.source === 'google_maps' || lead.source === 'manual') return null
  const label = AD_SOURCE_LABELS[lead.source] ?? `um formulário/canal específico (origem: "${lead.source}")`
  const notes = lead.notes?.trim() ? `, com esta informação adicional: "${lead.notes.trim()}"` : ''
  return `${label}${notes}`
}

export async function generateFirstContactMessage(
  agentConfig: AgentConfig,
  unit: Unit,
  lead: Lead,
): Promise<string> {
  const apiKey = getOpenAIApiKey()
  if (!apiKey) throw new Error('OPENAI_API_KEY não está configurada.')

  const leadOrigin = describeLeadOrigin(lead)

  const systemPrompt = [
    buildSystemPrompt(agentConfig, unit, undefined, undefined, undefined, lead.enrichment_data),
    `Escreva a mensagem de primeiro contato para a empresa "${lead.company_name}"${lead.sector ? `, do setor de ${lead.sector}` : ''}.`,
    lead.enrichment_data?.summary || lead.enrichment_data?.website
      ? 'Personalize a mensagem com base na pesquisa sobre esta empresa: mostre que você entende o que ela faz e conecte com o que oferecemos, em vez de uma abertura genérica.'
      : 'Apresente-se, explique brevemente o motivo do contato e pergunte se pode compartilhar mais informações.',
    leadOrigin
      ? `Este lead veio de ${leadOrigin} — deixe isso claro logo no início da mensagem, mostrando que você está respondendo ao interesse que ele mesmo demonstrou. Nunca escreva como se fosse uma abordagem fria/não solicitada: isso é essencial para não ser denunciado como spam no WhatsApp.`
      : '',
  ]
    .filter(Boolean)
    .join(' ')

  return generateChatReply({
    apiKey,
    systemPrompt,
    history: [{ role: 'user', content: 'Inicie a conversa com este lead.' }],
  })
}

/**
 * Contexto real do handoff Recepcionista → Sales (item 3 do pedido de
 * 2026-08-14): o histórico da conversa que já rolou com a Recepcionista e
 * o motivo extraído da escalação, para o SDR assumir SABENDO do que se
 * trata, em vez de mandar a abertura fria genérica de
 * generateFirstContactMessage (feita pra lead novo sem histórico nenhum).
 */
export type HandoffContext = {
  /** Últimas mensagens da conversa com a Recepcionista (mesma janela de fetchCustomerHistory/fetchLeadConversationHistory em lib/receptionist/engine.ts). */
  history: ChatMessage[]
  /** Motivo do handoff já extraído pela Recepcionista (extraction.handoff_reason). */
  reason: string
  /** persona_name da Recepcionista, pra o SDR se referir a quem passou a dúvida. */
  fromPersonaName: string
}

/**
 * Igual a generateFirstContactMessage, mas para quando o lead já vem de
 * um handoff da Recepcionista (não é um lead novo sem contexto): usa o
 * HISTÓRICO REAL da conversa como `history` do modelo (em vez do
 * placeholder "Inicie a conversa com este lead") para que a mensagem gerada
 * responda de fato à dúvida que travou a Recepcionista, e instrui o modelo
 * a se apresentar brevemente como alguém do time comercial assumindo o
 * assunto — nunca fingir ser a mesma pessoa que já conversou (o número já é
 * outro, então a troca é perceptível de qualquer forma).
 */
export async function generateHandoffMessage(
  agentConfig: AgentConfig,
  unit: Unit,
  lead: Lead,
  handoff: HandoffContext,
): Promise<string> {
  const apiKey = getOpenAIApiKey()
  if (!apiKey) throw new Error('OPENAI_API_KEY não está configurada.')

  const systemPrompt = [
    buildSystemPrompt(agentConfig, unit, undefined, undefined, undefined, lead.enrichment_data),
    `Você está assumindo esta conversa: ${handoff.fromPersonaName}, da recepção, encaminhou para o time comercial. Motivo do encaminhamento: ${handoff.reason}.`,
    'Escreva a sua PRIMEIRA mensagem nesta conversa: apresente-se em poucas palavras como alguém do time comercial que está assumindo essa dúvida específica (nunca finja ser a mesma pessoa que já conversou) e, na mesma mensagem, responda de fato ao que a pessoa perguntou/precisa, usando o HISTÓRICO da conversa abaixo — nunca invente informação que não esteja nesse histórico ou na ficha da empresa.',
  ]
    .filter(Boolean)
    .join(' ')

  const chatHistory: ChatMessage[] = [
    ...handoff.history,
    { role: 'user', content: 'Assuma esta conversa agora e responda a esta pessoa.' },
  ]

  return generateChatReply({ apiKey, systemPrompt, history: chatHistory })
}

export async function generateFollowUpMessage(
  agentConfig: AgentConfig,
  unit: Unit,
  lead: Lead,
  history: Conversation[],
): Promise<string> {
  const apiKey = getOpenAIApiKey()
  if (!apiKey) throw new Error('OPENAI_API_KEY não está configurada.')

  const systemPrompt = [
    buildSystemPrompt(agentConfig, unit, undefined, undefined, undefined, lead.enrichment_data),
    `A empresa "${lead.company_name}" está sem responder há alguns dias.`,
    'Escreva UMA mensagem curta de follow-up: retome o assunto da conversa com leveza, sem pressionar, e termine com uma pergunta simples que facilite a resposta.',
    'Não repita a mensagem anterior nem peça desculpas por insistir.',
  ].join(' ')

  const chatHistory: ChatMessage[] = history.map((row) => ({
    role: row.direction === 'inbound' ? 'user' : 'assistant',
    content: row.content,
  }))
  chatHistory.push({ role: 'user', content: 'Gere a mensagem de follow-up para este lead.' })

  return generateChatReply({ apiKey, systemPrompt, history: chatHistory })
}

/**
 * Fallback semântico (mesmo padrão do extrator de intenção da Recepcionista,
 * lib/receptionist/engine.ts) para quando NENHUMA palavra-chave configurada
 * bate — string.includes sozinho só pega quem usa exatamente a palavra
 * cadastrada; alguém que escreve "quero desistir do contrato" ou "isso é um
 * absurdo, vou processar vocês" nunca escalava se a keyword configurada
 * fosse só "cancelar" ou "reclamação". Best-effort: falha aqui nunca deve
 * impedir a resposta normal do SDR, só significa "sem escalação semântica
 * desta vez" (mesmo comportamento de antes desta função existir).
 */
async function findSemanticEscalationReason(incomingText: string, apiKey: string): Promise<string | null> {
  try {
    const result = await generateStructuredReply<{ needs_escalation?: boolean; reason?: string | null }>({
      apiKey,
      systemPrompt: [
        'Você está analisando a ÚLTIMA mensagem de um cliente numa conversa de vendas/atendimento.',
        'Decida se ela exige escalação urgente para um humano AGORA — casos como ameaça de processo/jurídico, acusação grave (fraude, golpe), pedido explícito de cancelamento/rescisão de contrato, reclamação séria com ameaça de cancelamento, ou pedido explícito de falar com um humano/gerente.',
        'NÃO escale dúvida comum, negociação normal de preço/condições, ou qualquer coisa que um vendedor consiga responder sozinho.',
        'Responda SOMENTE um JSON válido: {"needs_escalation": boolean, "reason": string|null}. "reason" é uma frase curta explicando o motivo, só quando needs_escalation for true.',
      ].join(' '),
      history: [{ role: 'user', content: incomingText }],
      maxTokens: 150,
    })
    if (result.needs_escalation && result.reason) return result.reason
    return null
  } catch (error) {
    // Best-effort mesmo (nunca impede a resposta normal do SDR), mas uma
    // falha aqui não pode ficar indistinguível de "genuinamente não precisa
    // escalar" — sem log, uma ameaça jurídica real que coincidisse com uma
    // falha de rede/parse passaria batido sem ninguém saber que a checagem
    // nem rodou.
    console.error('[sdr] falha na checagem semântica de escalação:', error instanceof Error ? error.message : error)
    return null
  }
}

async function findEscalationReason(
  incomingText: string,
  agentConfig: AgentConfig,
): Promise<string | null> {
  const keywords = agentConfig.escalation_rules?.keywords ?? []
  const matched = keywords.find((keyword) =>
    incomingText.toLowerCase().includes(keyword.toLowerCase()),
  )
  if (matched) return `palavra-chave de escalação detectada ("${matched}")`

  const apiKey = getOpenAIApiKey()
  if (!apiKey) return null
  return findSemanticEscalationReason(incomingText, apiKey)
}

async function reportAgentFailure(params: {
  supabase: SupabaseClient
  unit: Unit
  lead: Lead
  source: SystemEventSource
  eventType: string
  message: string
  metadata?: Record<string, unknown>
}): Promise<void> {
  const { supabase, unit, lead, source, eventType, message, metadata } = params

  await logSystemEvent(supabase, {
    level: 'error',
    source,
    eventType,
    message,
    orgId: unit.org_id,
    unitId: unit.id,
    leadId: lead.id,
    metadata,
  })

  // Notifica o responsável por e-mail, com janela anti-spam de 6h por tipo de falha/unidade
  const notify = await shouldNotifyForEvent(supabase, { eventType, unitId: unit.id })
  if (!notify || !unit.org_id) return

  const { data: org } = await supabase
    .from('organizations')
    .select('owner_email')
    .eq('id', unit.org_id)
    .maybeSingle()

  const ownerEmail = (org as { owner_email: string | null } | null)?.owner_email
  if (ownerEmail) {
    await sendTechnicalAlertEmail({
      to: ownerEmail,
      unitName: unit.name,
      problem: message,
      impact: `O lead "${lead.company_name}" enviou uma mensagem e não recebeu resposta automática.`,
    })
  }
}

export type ProcessInboundResult = { dealHandoffReady: boolean }

export async function processInboundMessage(params: {
  supabase: SupabaseClient
  unit: Unit
  lead: Lead
  incomingText: string
  /** Linha inbound que disparou este processamento. Permite descartar turnos
   * antigos quando a Evolution libera várias mensagens represadas de uma vez. */
  inboundMessageId?: string
  /** Cliente mandou a mensagem por áudio → resposta também deve ser em áudio (item 1 do pedido de voz). */
  wasAudioMessage?: boolean
}): Promise<ProcessInboundResult> {
  const { supabase, unit, lead, incomingText, inboundMessageId, wasAudioMessage } = params
  const noHandoff: ProcessInboundResult = { dealHandoffReady: false }

  const { data: agentConfig } = await supabase
    .from('agent_configs')
    .select('*')
    .eq('unit_id', unit.id)
    .eq('agent_type', 'sdr')
    .maybeSingle()

  const config = agentConfig as AgentConfig | null
  if (!config || !config.is_active) {
    await logSystemEvent(supabase, {
      level: 'warning',
      source: 'system',
      eventType: 'agent_not_configured',
      message: `Mensagem recebida na unidade "${unit.name}" mas o AI Sales Representative está ${config ? 'inativo' : 'sem configuração'} — nenhuma resposta enviada.`,
      orgId: unit.org_id,
      unitId: unit.id,
      leadId: lead.id,
    })
    return noHandoff
  }

  if (await isHumanInterventionActive(supabase, { unitId: unit.id, contactId: lead.id })) {
    console.log(`[conversation_engine] intervenção humana ativa para o lead "${lead.contact_name || lead.company_name}" na unidade "${unit.name}" — resposta automática suprimida.`)
    return noHandoff
  }

  // A Evolution/Baileys pode entregar uma rajada atrasada em paralelo. Dê
  // uma janela curta para os demais webhooks gravarem seus inbounds e deixe
  // somente a mensagem mais nova gerar resposta. Ela verá toda a rajada no
  // histórico; as anteriores não devem produzir respostas concorrentes.
  if (inboundMessageId) {
    await new Promise((resolve) => setTimeout(resolve, 750))
    const { data: latestInbound } = await supabase
      .from('conversations')
      .select('id')
      .eq('lead_id', lead.id)
      .eq('direction', 'inbound')
      .order('sent_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()

    if ((latestInbound as { id: string } | null)?.id !== inboundMessageId) {
      return noHandoff
    }
  }

  // Responder mensagem RECEBIDA de um lead já em conversa é sempre
  // livre: sem checar active_hours nem daily_limit — esses guard-rails
  // valem só para disparos proativos (primeiro contato, follow-up). O
  // lead engajado que responde de madrugada recebe resposta na hora,
  // quantas mensagens forem necessárias para fechar o negócio. A
  // escalação só ocorre por palavra-chave configurada.

  // Busca as ÚLTIMAS 40 mensagens (não as primeiras): ordena por mais
  // recente e reverte pra ordem cronológica depois — mesmo bug corrigido
  // em fetchCustomerHistory (lib/receptionist/engine.ts): ascending+limit
  // direto devolve as mensagens MAIS ANTIGAS, deixando a pergunta atual
  // do lead fora da janela em conversas longas.
  const { data: history } = await supabase
    .from('conversations')
    .select('*')
    .eq('lead_id', lead.id)
    .order('sent_at', { ascending: false })
    .limit(40)

  const historyRows = ((history as Conversation[] | null) ?? []).reverse()

  // Avisa parceiros (API de parceiro, ex.: Smarter) que o lead respondeu.
  await emitPartnerEvent(supabase, {
    orgId: unit.org_id,
    unitId: unit.id,
    type: 'lead.message.received',
    data: { lead_id: lead.id, text: incomingText, was_audio: Boolean(wasAudioMessage) },
  })

  const escalationReason = await findEscalationReason(
    incomingText,
    config,
  )

  if (escalationReason) {
    // Tenta enviar uma mensagem de confirmação ao cliente (best-effort,
    // sem deixar uma falha aqui impedir o e-mail de escalação).
    const channelType = getUnitChannelType(unit)
    const apiKey = getOpenAIApiKey()
    if (apiKey && lead.phone) {
      try {
        const sdrChannel = channelType === 'sms' ? null : await resolveWhatsappChannel(supabase, unit, 'sdr')
        const channel = getMessagingChannel(unit, supabase, sdrChannel?.config ?? null)
        if (channel) {
          const systemPrompt = [
            buildSystemPrompt(config, unit, undefined, undefined, undefined, lead.enrichment_data),
            'Escreva uma mensagem BREVE (máximo 2 frases) reconhecendo a mensagem do cliente e avisando que alguém do time vai dar continuidade em breve — sem fazer promessas de prazos, mantendo o tom natural e o idioma combinado.',
          ].join(' ')

          const acknowledgmentMessage = await generateChatReply({
            apiKey,
            systemPrompt,
            history: [{ role: 'user', content: incomingText }],
          })

          if (acknowledgmentMessage) {
            const sentAt = new Date().toISOString()
            const { data: outboundRow } = await supabase
              .from('conversations')
              .insert({
                lead_id: lead.id,
                unit_id: unit.id,
                channel: channelType,
                direction: 'outbound',
                content: acknowledgmentMessage,
                status: 'sent',
                sent_at: sentAt,
              })
              .select('id')
              .single()

            try {
              await channel.sendMessage(lead.phone, acknowledgmentMessage, { voiceReply: wasAudioMessage })
            } catch (error) {
              if (outboundRow) {
                await supabase.from('conversations').update({ status: 'failed' }).eq('id', outboundRow.id)
              }
              console.error(
                `[conversation_engine] Falha ao enviar mensagem de confirmação de escalação: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
              )
            }
          }
        }
      } catch (error) {
        console.error(
          `[conversation_engine] Falha ao gerar/enviar mensagem de confirmação de escalação: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
        )
      }
    }

    // Envia e-mail de escalação ao proprietário da unidade
    const { data: org } = await supabase
      .from('organizations')
      .select('owner_email')
      .eq('id', unit.org_id)
      .maybeSingle()

    const ownerEmail = (org as { owner_email: string | null } | null)?.owner_email
    if (ownerEmail) {
      const result = await sendEscalationEmail({
        to: ownerEmail,
        unitName: unit.name,
        leadName: lead.company_name,
        leadPhone: lead.phone,
        reason: escalationReason,
        lastMessage: incomingText,
      })
      if (!result.ok) {
        await logSystemEvent(supabase, {
          level: 'error',
          source: 'resend',
          eventType: 'escalation_email_failed',
          message: `Conversa escalada para humano mas o e-mail de aviso falhou: ${result.error ?? 'erro desconhecido'}`,
          orgId: unit.org_id,
          unitId: unit.id,
          leadId: lead.id,
        })
      }
    } else {
      await logSystemEvent(supabase, {
        level: 'warning',
        source: 'system',
        eventType: 'escalation_without_email',
        message: `Conversa do lead "${lead.company_name}" escalada (${escalationReason}), mas a organização não tem owner_email para ser avisada.`,
        orgId: unit.org_id,
        unitId: unit.id,
        leadId: lead.id,
      })
    }
    return noHandoff
  }

  const apiKey = getOpenAIApiKey()
  if (!apiKey) {
    await reportAgentFailure({
      supabase,
      unit,
      lead,
      source: 'openai',
      eventType: 'missing_env_openai',
      message: 'OPENAI_API_KEY não está configurada — o AI Sales Representative não consegue gerar respostas.',
    })
    return noHandoff
  }

  const channelType = getUnitChannelType(unit)
  // Instância dedicada ao Sales Rep (migration 051), quando existir — sem
  // isso, a resposta saía sempre pelo número compartilhado histórico da
  // unidade (getEvolutionConfig sem override), mesmo com o cliente tendo
  // conectado um número dedicado ao Sales Rep via QR code.
  const sdrChannel = channelType === 'sms' ? null : await resolveWhatsappChannel(supabase, unit, 'sdr')
  const channel = getMessagingChannel(unit, supabase, sdrChannel?.config ?? null)
  if (!channel) {
    await reportAgentFailure({
      supabase,
      unit,
      lead,
      source: channelType === 'sms' ? 'twilio' : 'evolution',
      eventType: channelType === 'sms' ? 'missing_env_twilio' : 'missing_env_evolution',
      message: `${channelType === 'sms' ? 'Twilio' : 'Evolution API'} não configurada para a unidade "${unit.name}" — o agente não consegue enviar mensagens no ${channelLabel(channelType)}.`,
    })
    return noHandoff
  }

  // Fechamento de negócio (item 2): só faz sentido levantar dados de
  // fechamento quando o próprio agente conduz a venda até o fim
  // (fecha_sozinho) e o lead ainda não fechou — se ele só qualifica e
  // passa para um humano, o fechamento real acontece fora da conversa e
  // este agente não tem como observá-lo. Os campos a perguntar (`fields`)
  // são EXATAMENTE os ensinados na entrevista para esta configuração —
  // nunca um formato fixo (ver closingFields em lib/conversation-engine.ts).
  const businessProfile = (config.business_profile ?? {}) as Record<string, unknown>
  const closesAlone = businessProfile.fechamento === 'fecha_sozinho'
  const fields = closingFields(businessProfile)
  let dealProfile = (lead.deal_profile ?? {}) as SalesDealProfile
  let dealConfirmedThisTurn = false

  if (closesAlone && !lead.deal_closed_at) {
    try {
      const extraction = await generateStructuredReply<DealExtractionOutput>({
        apiKey,
        systemPrompt: buildDealExtractorPrompt(fields, dealProfile),
        history: [{ role: 'user', content: incomingText }],
        maxTokens: fields.length > 0 ? 500 : 200,
      })
      if (fields.length > 0) dealProfile = mergeDealProfile(dealProfile, extraction.deal_profile_updates)
      dealConfirmedThisTurn = extraction.deal_confirmed === true
    } catch (error) {
      // Extração é best-effort: uma falha aqui não pode travar a resposta ao cliente.
      console.error(
        `[conversation_engine] extração de fechamento falhou: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  const chatHistory: ChatMessage[] = historyRows.map((row) => ({
    role: row.direction === 'inbound' ? 'user' : 'assistant',
    content: row.content,
  }))
  // No webhook, o inbound já foi persistido antes de entrar no motor. Não
  // repita a mesma mensagem no prompt; chamadas internas antigas, que não
  // passam inboundMessageId, continuam anexando incomingText normalmente.
  if (!inboundMessageId || historyRows.at(-1)?.id !== inboundMessageId) {
    chatHistory.push({ role: 'user', content: incomingText })
  }

  // Ficha da Empresa compartilhada entre todos os funcionários digitais
  // (organizations.business_profile, migration 025) — soma-se à ficha
  // específica deste Sales Rep sem substituí-la (buildCombinedBusinessContext).
  const organizationProfile = await fetchOrganizationBusinessProfile(supabase, unit.org_id)

  // Biblioteca de anexos deste funcionário (migration 036). Só quando há
  // pelo menos um material ativo é que a resposta passa a sair em JSON
  // (schema com attachment_id) — sem nenhum configurado, mantém o caminho
  // de texto puro de sempre (generateChatReply), sem custo/risco extra.
  const availableAttachments = await fetchActiveAttachments(supabase, unit, 'sdr')
  const attachments = filterAttachmentsForAudience(availableAttachments, {
    conversationText: [...chatHistory.map((message) => message.content), incomingText].join('\n'),
    franchiseLead: lead.source === 'smarter_franquia_crm' || lead.sector === 'interesse_em_franquia',
  })
  const attachmentsContext = buildAttachmentsContext(attachments, incomingText)

  let reply: string
  let chosenAttachment: EmployeeAttachment | null = null
  try {
    if (attachments.length > 0) {
      const structured = await generateStructuredReply<{ reply?: string; attachment_id?: string | null }>({
        apiKey,
        systemPrompt: [
          buildSystemPrompt(config, unit, dealProfile, organizationProfile, attachmentsContext, lead.enrichment_data),
          'Responda SOMENTE um JSON válido: {"reply": string, "attachment_id": string|null}. O campo "reply" é a mensagem normal que você mandaria ao cliente, seguindo à risca todas as regras de tom, tamanho e idioma já combinadas acima. O campo "attachment_id" é o id do material a enviar agora (ver MATERIAIS DISPONÍVEIS PARA ENVIAR acima), ou null se nenhum se aplica a esta mensagem.',
        ].join(' '),
        history: chatHistory,
        // Preserva o tom conversacional de generateChatReply (0.7) — o
        // default 0.2 de generateStructuredReply é pensado pra extractors
        // determinísticos, não pra esta resposta que o cliente vai ler.
        temperature: 0.7,
      })
      reply = (structured.reply ?? '').trim()
      const attachmentId = structured.attachment_id ?? null
      chosenAttachment = attachmentId ? attachments.find((a) => a.id === attachmentId) ?? null : null
    } else {
      reply = await generateChatReply({
        apiKey,
        systemPrompt: buildSystemPrompt(config, unit, dealProfile, organizationProfile, undefined, lead.enrichment_data),
        history: chatHistory,
      })
    }
  } catch (error) {
    await reportAgentFailure({
      supabase,
      unit,
      lead,
      source: 'openai',
      eventType: 'openai_api_error',
      message: `Falha na OpenAI ao gerar resposta: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
    })
    return noHandoff
  }

  if (!reply) return noHandoff

  if (!lead.phone) {
    await logSystemEvent(supabase, {
      level: 'warning',
      source: 'system',
      eventType: 'lead_without_phone',
      message: `Lead "${lead.company_name}" respondeu mas não tem telefone cadastrado — resposta não enviada.`,
      orgId: unit.org_id,
      unitId: unit.id,
      leadId: lead.id,
    })
    return noHandoff
  }

  // Anexo escolhido pelo modelo (se algum): links (e PDFs no SMS, que não
  // segura arquivo real) sempre viram URL embutida no próprio texto; PDFs
  // em WhatsApp/e-mail viram um anexo de verdade, enviado pelo canal.
  let outgoingText = reply
  let attachmentPayload: { title: string; url: string; fileName?: string | null } | undefined
  if (chosenAttachment) {
    if (chosenAttachment.kind === 'link' || channelType === 'sms') {
      outgoingText = `${reply}\n\n${chosenAttachment.title}: ${chosenAttachment.file_url}`
    } else {
      attachmentPayload = {
        title: chosenAttachment.title,
        url: chosenAttachment.file_url,
        fileName: chosenAttachment.file_name,
      }
    }
  }

  // Grava a linha outbound ANTES de enviar (não depois): a Evolution API
  // pode entregar o eco do próprio envio pelo webhook quase no mesmo
  // instante em que despacha a mensagem, antes mesmo de nossa chamada
  // `sendMessage` retornar. Se o insert só acontecesse depois do envio,
  // esse eco chegava ao webhook antes de existir uma linha outbound para
  // `isRecentOutboundEcho` (inbound-router.ts) comparar — o guard falhava
  // silenciosamente, o eco virava uma mensagem inbound "nova" e podia ser
  // atribuído a outro lead pelo matching de telefone por sufixo
  // (phonesMatch), reproduzindo em produção o padrão que já derrubou este
  // número de WhatsApp antes (ver isRecentOutboundEcho em inbound-router.ts).
  const sentAt = new Date().toISOString()
  const { data: outboundRow } = await supabase
    .from('conversations')
    .insert({
      lead_id: lead.id,
      unit_id: unit.id,
      channel: channelType,
      direction: 'outbound',
      content: outgoingText,
      status: 'sent',
      sent_at: sentAt,
    })
    .select('id')
    .single()

  try {
    await channel.sendMessage(lead.phone, outgoingText, { voiceReply: wasAudioMessage, attachment: attachmentPayload })
  } catch (error) {
    // Marca a linha já gravada como falha (a mensagem nunca chegou), em vez
    // de inserir uma segunda linha — o histórico continua mostrando a
    // falha na tela de Conversas.
    if (outboundRow) {
      await supabase.from('conversations').update({ status: 'failed' }).eq('id', outboundRow.id)
    } else {
      await supabase.from('conversations').insert({
        lead_id: lead.id,
        unit_id: unit.id,
        channel: channelType,
        direction: 'outbound',
        content: outgoingText,
        status: 'failed',
        sent_at: new Date().toISOString(),
      })
    }

    await reportAgentFailure({
      supabase,
      unit,
      lead,
      source: channelType === 'sms' ? 'twilio' : 'evolution',
      eventType: channelType === 'sms' ? 'twilio_send_failed' : 'evolution_send_failed',
      message: `Falha ao enviar resposta via ${channelLabel(channelType)}: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
    })
    return noHandoff
  }

  await emitPartnerEvent(supabase, {
    orgId: unit.org_id,
    unitId: unit.id,
    type: 'lead.message.sent',
    data: { lead_id: lead.id, text: outgoingText, origin: 'sales_rep' },
  })

  // Só fecha quando todos os campos ensinados para este fechamento
  // estiverem coletados (lista vazia = nada ensinado para perguntar, então
  // basta a confirmação).
  const readyToClose =
    closesAlone && !lead.deal_closed_at && dealConfirmedThisTurn && isDealProfileComplete(fields, dealProfile)

  const leadUpdate: Record<string, unknown> = { last_contacted_at: sentAt }
  if (closesAlone && !lead.deal_closed_at) {
    if (fields.length > 0) leadUpdate.deal_profile = dealProfile
    if (readyToClose) {
      leadUpdate.status = 'won'
      leadUpdate.deal_closed_at = sentAt
    }
  }
  const { error: updateError } = await supabase.from('leads').update(leadUpdate).eq('id', lead.id)

  // Guarda contra invenção (Fase 7): o handoff Sales→Recrutador e o sync
  // pro CRM da Smarter tratam isto como "negócio fechado de verdade" —
  // NUNCA disparar isso se o UPDATE que devia marcar status='won' falhou
  // (a réplica só falava em "vou finalizar isso internamente", mas o
  // resto do sistema até agora não checava se esse "internamente"
  // realmente aconteceu).
  if (updateError) {
    // Não usa reportAgentFailure aqui de propósito: aquele helper manda um
    // e-mail de alerta pro dono com o texto fixo "não recebeu resposta
    // automática", que seria enganoso — a resposta FOI enviada, só o
    // registro de fechamento no banco falhou.
    await logSystemEvent(supabase, {
      level: 'error',
      source: 'system',
      eventType: 'deal_close_persist_failed',
      message: `Falha ao gravar fechamento de negócio do lead "${lead.company_name}": ${updateError.message}`,
      orgId: unit.org_id,
      unitId: unit.id,
      leadId: lead.id,
    })
    return { dealHandoffReady: false }
  }

  if ('status' in leadUpdate) {
    await syncLeadToSmarterCrm(supabase, unit, { ...lead, ...leadUpdate } as Lead, { statusChanged: true })
  }

  if (readyToClose) {
    await emitPartnerEvent(supabase, {
      orgId: unit.org_id,
      unitId: unit.id,
      type: 'lead.deal_won',
      data: { lead_id: lead.id, deal_profile: dealProfile, closed_at: sentAt },
    })
  }

  return { dealHandoffReady: readyToClose }
}
