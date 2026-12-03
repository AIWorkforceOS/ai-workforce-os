import type { Locale } from '@/lib/i18n/config'

export type MessagingChannelType = 'whatsapp' | 'sms'
export type WhatsappConnectionMode = 'economy' | 'official_requested' | 'official'

// ------------------------------------------------------------
// Agenda Inteligente (Fase 2, migration 026)
// ------------------------------------------------------------

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'

/** Janela de horário no fuso da unidade, formato 'HH:MM' 24h. */
export type TimeInterval = { start: string; end: string }

/**
 * Grade semanal usada em units.business_hours e employees.availability.
 * Dia ausente ou com array vazio = fechado/indisponível naquele dia.
 * Jsonb vazio ({}) = nunca configurado — use os accessors de
 * lib/scheduling.ts, que aplicam defaults sensatos.
 */
export type WeeklySchedule = Partial<Record<Weekday, TimeInterval[]>>

/** Configuração de agenda da unidade (units.scheduling_settings). No banco o jsonb pode estar vazio/parcial — use getSchedulingSettings() para obter todos os campos preenchidos. */
export type SchedulingSettings = {
  /** granularidade dos slots ofertados, em minutos */
  slot_interval_minutes: number
  /** antecedência mínima para criar um agendamento, em minutos */
  min_notice_minutes: number
  /** horizonte máximo de agendamento, em dias */
  max_advance_days: number
  /** quantas horas antes do horário o lembrete automático é enviado */
  reminder_hours_before: number
  /** envia mensagem automática de confirmação ao criar o agendamento */
  confirmation_enabled: boolean
  /** envia lembrete automático antes do horário */
  reminders_enabled: boolean
}

export type Unit = {
  id: string
  org_id: string | null
  name: string
  slug: string
  whatsapp_instance_id: string | null
  whatsapp_phone: string | null
  /**
   * WhatsApp do gestor/dono responsável pela unidade (migration 074) —
   * recebe o resumo diário da agenda e é reconhecido como comando
   * administrativo pela Recepcionista (não cliente comum). Null/ausente =
   * notificação/comando administrativo desativados. Opcional no tipo
   * (tem default null no banco) pra não quebrar fixtures de teste
   * pré-existentes que constroem Unit sem ele — mesmo padrão de
   * whatsapp_connect_token acima.
   */
  manager_whatsapp_phone?: string | null
  email_from: string | null
  email_reply_to: string | null
  /** URL pública da logo da unidade (Supabase Storage, bucket unit-logos), usada no template de e-mail do Sales Rep. */
  logo_url: string | null
  /** Cor de destaque (hex) do e-mail de prospecção — null usa o padrão da plataforma (migration 064). */
  email_accent_color: string | null
  /** Linha extra no rodapé do e-mail de prospecção (ex. razão social, endereço) — migration 064. */
  email_footer_note: string | null
  region_city: string | null
  region_state: string | null
  evolution_api_url: string | null
  evolution_api_key: string | null
  evolution_instance_name: string | null
  /** economy = QR/Evolution; official_requested = aguardando onboarding Meta; official = Cloud API ativa. */
  whatsapp_connection_mode?: WhatsappConnectionMode
  /** Identificadores da Meta Cloud API. */
  meta_whatsapp_phone_number_id?: string | null
  meta_whatsapp_waba_id?: string | null
  meta_whatsapp_display_phone?: string | null
  /** Credencial BISU cifrada com AES-GCM; só é decifrada no servidor. */
  meta_whatsapp_access_token_encrypted?: string | null
  /** Canal de mensagens escolhido pela unidade. Null = padrão histórico (whatsapp). */
  messaging_channel: MessagingChannelType | null
  twilio_account_sid: string | null
  twilio_auth_token: string | null
  twilio_phone_number: string | null
  /** Idioma padrão de atendimento da unidade. Null = padrão histórico (pt). */
  default_conversation_language: Locale | null
  intake_token: string | null
  /** native = CRM próprio do Alizo (padrão). smarter = leads também são espelhados no CRM de parceiros da Smarter (migration 018). */
  crm_integration_mode: 'native' | 'smarter'
  /** Token de parceiro (Bearer) da API de CRM da Smarter para esta unidade — segredo. Só usado quando crm_integration_mode = 'smarter'. */
  smarter_crm_partner_token: string | null
  /** native = pipeline de recrutamento próprio do Alizo (padrão). smarter = vagas/candidatos também são publicados no sistema de vagas da Smarter (migration 019). */
  recruiting_integration_mode: 'native' | 'smarter'
  /** Token de parceiro (Bearer) das rotas de vagas/candidaturas da Smarter para esta unidade — segredo. Só usado quando recruiting_integration_mode = 'smarter'. */
  smarter_recruiting_partner_token: string | null
  /** id da Company desta unidade no Sistema Smarter — obrigatório para publicar vaga (POST /api/partners/vacancies companyId). Sem ele a integração fica incompleta mesmo com token configurado. */
  smarter_recruiting_company_id: string | null
  /** Token de parceiro (Bearer, escopo marketing) da API de campanhas da Smarter para esta unidade — segredo. Presente = o cron do Traffic Specialist espelha campanhas via lib/traffic/smarter-campaigns.ts (migration 023). Null = sem espelhamento, comportamento atual. */
  smarter_marketing_partner_token: string | null
  /** Token público de baixo risco para POST /api/public/lead-intake (migration 022) — cria lead simples e dispara o primeiro contato, sem login de usuário. Não confundir com os tokens de parceiro acima (direção oposta: aqui é fonte externa escrevendo no Alizo). */
  public_lead_intake_token: string | null
  /**
   * Token público de baixo risco para /connect-whatsapp/[id] e as rotas
   * /api/public/units/[id]/whatsapp/* (migration 068, achado P1.2) — sem
   * ele, qualquer um com o unit_id conseguia re-parear o WhatsApp da
   * unidade. Opcional no tipo (tem default/not-null no banco) pra não
   * quebrar fixtures de teste pré-existentes que constroem Unit sem ele.
   */
  whatsapp_connect_token?: string | null
  /** Fuso IANA da unidade (migration 026). Todos os horários de agenda são interpretados neste fuso. */
  timezone: string
  /** Grade semanal de funcionamento (migration 026). Vazio = default de getBusinessHours(). */
  business_hours: WeeklySchedule
  /** Configuração de agenda (migration 026), possivelmente vazia/parcial no banco. Use getSchedulingSettings(). */
  scheduling_settings: Partial<SchedulingSettings>
  /** Nome da empresa que cobra, para aparecer na fatura em PDF (migration 048). Null = usa units.name. */
  billing_company_name: string | null
  /** Endereço de quem cobra, para a fatura em PDF (migration 048). */
  billing_address: string | null
  /** E-mail de quem cobra, para a fatura em PDF (migration 048). */
  billing_email: string | null
  /** Telefone de quem cobra, para a fatura em PDF (migration 048). */
  billing_phone: string | null
  /** Instruções de pagamento em texto livre (Zelle/PIX/etc.), para a fatura em PDF e o e-mail (migration 048). */
  billing_payment_instructions: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

/**
 * Instância WhatsApp dedicada a um funcionário (agent_type) dentro de uma
 * unidade (migration 051) — permite que a mesma unidade tenha vários
 * números reais, cada um respondido por um funcionário digital diferente
 * (ex.: Sales Rep e Recepcionista). Unidades sem linha aqui para um
 * agent_type caem no fallback histórico (units.evolution_instance_name/
 * whatsapp_phone — ver resolveWhatsappChannel em lib/evolution.ts).
 */
export type UnitWhatsappChannel = {
  id: string
  org_id: string
  unit_id: string
  agent_type: string
  evolution_instance_name: string
  whatsapp_phone: string | null
  created_at: string
  updated_at: string
}

/** Como o valor padrão a pagar ao colaborador é interpretado (migration 030). */
export type EmployeePayType = 'per_service' | 'per_hour' | 'per_day' | 'percent'

/** Colaborador humano da unidade (tabela employees, migration 004; campos de agenda na 026; operação na 030). */
export type Employee = {
  id: string
  org_id: string | null
  unit_id: string | null
  name: string
  email: string | null
  phone: string | null
  /** admin | manager | staff | technician | sdr | support */
  role: string
  /** função/especialidade operacional livre (ex.: "Limpeza residencial") — migration 030 */
  specialty: string | null
  /** valor padrão a pagar por serviço executado, interpretado conforme default_pay_type. Null = sem padrão. */
  default_pay: number | null
  default_pay_type: EmployeePayType
  is_active: boolean
  /** true = aparece como profissional atendendo agenda (migration 026) */
  is_schedulable: boolean
  /** true = este profissional usa viagem/check-in com GPS nas ordens (migration 091) */
  requires_checkin: boolean
  /** grade semanal de disponibilidade (migration 026). Vazio = segue o horário da unidade. */
  availability: WeeklySchedule
  created_at: string
  updated_at: string
}

export type DashboardSummaryRow = {
  org_id: string | null
  org_name: string | null
  unit_id: string | null
  unit_name: string | null
  region_city: string | null
  region_state: string | null
  total_leads: number
  new_leads: number
  active_leads: number
  won_leads: number
  total_conversations: number
  conversations_today: number
}

export type AgentTone = 'professional' | 'friendly' | 'formal'

export type ActiveHours = {
  start: string
  end: string
  days: number[]
}

export type InterviewStatus = 'pending' | 'in_progress' | 'completed'

export type InterviewTranscriptEntry = {
  role: 'user' | 'assistant'
  content: string
  /** true quando esta mensagem do agente foi a pergunta final obrigatória ("tem mais alguma coisa?") */
  asked_final?: boolean
}

/** Correção ensinada pelo dono ao testar o funcionário na tela "Testar Funcionário" (migration 025, sub-etapa 5/7). */
export type TrainingCorrectionEntry = {
  timestamp: string
  /** resumo do momento da simulação em que a correção se aplica (ex.: o que o cliente simulado disse + o que o agente respondeu) */
  context: string
  correction: string
}

/**
 * Perfil de segmentação da prospecção autônoma do Sales Rep (migration 049).
 * Tudo texto livre — não há lista fixa de setores. Lido AO VIVO a cada
 * execução do cron de prospecção: mudou a config hoje, o cron já busca
 * com a config nova na próxima rodada.
 */
export type ProspectingProfile = {
  mode?: 'business_types' | 'general'
  /** tipos de negócio em texto livre (ex.: "academias", "padarias", "curso profissionalizante") */
  business_types?: string[]
  /** bairro/região específica em texto livre — complementa a cidade/estado da unidade */
  region?: string | null
  /** setor em texto livre quando mode = 'general' ("empresas em geral") */
  general_sector?: string | null
  /** faixa de nº de funcionários — METADADO aproximado, o Google Places não filtra por porte */
  headcount_range?: string | null
  regions?: { city: string; state: string; neighborhood?: string | null }[]
  exclude_large?: boolean
  exclude_external_ids?: string[]
  first_contact?: boolean
}

export type AgentConfig = {
  id: string
  unit_id: string
  agent_type: string
  persona_name: string
  persona_tone: AgentTone
  daily_limit: number
  active_hours: ActiveHours
  escalation_rules: { after_messages: number; keywords: string[] }
  sectors: string[]
  is_active: boolean
  /** perfil de segmentação da prospecção autônoma (migration 049) — só usado pelo SDR */
  prospecting_profile?: ProspectingProfile | null
  /** o que o funcionário aprendeu na entrevista de contratação (migration 012) */
  business_profile?: Record<string, unknown> | null
  interview_status?: InterviewStatus | null
  interview_transcript?: InterviewTranscriptEntry[] | null
  /** correções aprendidas testando o funcionário na simulação (migration 025) */
  training_corrections?: TrainingCorrectionEntry[] | null
  /** quando business_profile foi atualizado pela última vez (entrevista inicial ou retreinamento) — migration 029 */
  last_trained_at?: string | null
  /** conversa de retreinamento em andamento, zerada quando concluída — migration 029 */
  retrain_transcript?: InterviewTranscriptEntry[] | null
  certification_status?: 'ready' | 'missing_information' | 'requires_review'
  certification_issues?: string[] | null
  certified_at?: string | null
  certification_version?: number
  created_at: string
  updated_at: string
}

export type LeadStatus =
  | 'new'
  /** claim atômico transitório durante o envio do primeiro contato (lib/leads/lead-intake.ts) — nunca fica assim por muito tempo: vira 'contacted' no sucesso ou volta pra 'new' se falhar. */
  | 'contacting'
  | 'contacted'
  | 'replied'
  | 'negotiating'
  | 'won'
  | 'lost'
  | 'paused'
  /** importado do CRM de Franquias da Smarter (lib/sales/franquia-crm-sync.ts), aguardando decisão de pitch antes de entrar no fluxo de contato automático — deliberadamente diferente de 'new' pra não ser pego por triggerFirstContact/follow-up (ambos filtram por status='new'). Ver [[project_alizo_franquia_crm_bridge]]. */
  | 'imported_pending_review'

/** Pesquisa automática da empresa do lead antes do 1º contato (migration 037, lib/leads/enrichment.ts). Campos são melhor esforço: qualquer um pode faltar. */
export type LeadEnrichmentData = {
  website: string | null
  summary: string | null
  contact_email: string | null
  place_id: string | null
}

/** Máquina de estados do enrichment (migration 067) — ver lib/leads/enrichment.ts. */
export type LeadEnrichmentStatus =
  | 'enrichment_pending'
  | 'enrichment_processing'
  | 'email_found'
  | 'email_not_found'
  | 'retry_scheduled'
  | 'enrichment_failed'

export type Lead = {
  id: string
  unit_id: string
  company_name: string
  contact_name: string | null
  phone: string | null
  email: string | null
  sector: string | null
  city: string | null
  state: string | null
  source: string
  status: LeadStatus
  google_place_id: string | null
  /** id externo do lead no provedor de anúncio (leadgen_id do Meta, lead_id do Google Ads) — usado para não reprocessar reentrega do webhook (migration 050). */
  external_lead_id: string | null
  /** Pesquisa automática (Maps + site) antes do primeiro contato (migration 037). Null = ainda não pesquisado ou pesquisa não achou nada. */
  enrichment_data: LeadEnrichmentData | null
  enriched_at: string | null
  /**
   * Estado do enrichment (migration 067) — controla o retry automático.
   * Opcional no tipo (mesmo tendo default no banco) pra não quebrar
   * fixtures de teste pré-existentes que constroem Lead manualmente sem
   * esses campos; todo código que lê usa `?? valor-padrão` (ver
   * lib/leads/enrichment.ts e dashboard/leads/page.tsx).
   */
  enrichment_status?: LeadEnrichmentStatus
  enrichment_attempts?: number
  next_enrichment_retry_at?: string | null
  enrichment_source?: string | null
  enrichment_error?: string | null
  notes: string | null
  last_contacted_at: string | null
  /** dados de vaga levantados pelo Sales Rep na própria conversa ao fechar negócio (migration 013) */
  deal_profile: Record<string, unknown>
  deal_closed_at: string | null
  /** id do CrmLead correspondente no CRM da Smarter, quando a unidade usa crm_integration_mode = 'smarter' (migration 018). */
  smarter_crm_lead_id: string | null
  /** Responsável pelo lead (migration 105); null = sem responsável. */
  owner_user_id?: string | null
  /** Etapa do funil escolhida (migration 108); null = a primeira etapa do comportamento do status. */
  stage_id?: string | null
  created_at: string
  updated_at: string
}

export type CustomerStatus = 'active' | 'inactive'

export type Customer = {
  id: string
  org_id: string
  unit_id: string
  /** lead de origem quando o cliente veio do fechamento do Sales Rep (migration 024) */
  lead_id: string | null
  name: string
  phone: string | null
  email: string | null
  address: string | null
  city: string | null
  status: CustomerStatus
  tags: string[]
  source: string
  notes: string | null
  /** campos dinâmicos por segmento de negócio (ex.: quartos/banheiros em cleaning) — schema em lib/verticals/catalog.ts (migration 025) */
  custom_fields: Record<string, unknown>
  /** Preenchido quando este customer representa uma rede com Portal do Cliente próprio (ex.: "360 Service Provider" — Portal 360, migration 061). Ver lib/portal-360/data.ts. */
  client_company: string | null
  created_at: string
  updated_at: string
}

/** Serviço agendável da unidade (tabela services, migration 026). */
export type Service = {
  id: string
  org_id: string
  unit_id: string
  name: string
  duration_minutes: number
  /** intervalo reservado após o serviço antes do próximo slot */
  buffer_minutes: number
  /** quantos agendamentos simultâneos o mesmo slot comporta */
  capacity_per_slot: number
  price: number | null
  description?: string | null
  price_notes?: string | null
  booking_rules?: string | null
  cancellation_rules?: string | null
  customer_requirements?: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export type ResourceType = 'room' | 'equipment'

/** Sala ou equipamento alocável a um agendamento (tabela resources, migration 026). */
export type Resource = {
  id: string
  org_id: string
  unit_id: string
  type: ResourceType
  name: string
  capacity: number
  is_active: boolean
  created_at: string
  updated_at: string
}

export type AppointmentStatus =
  | 'scheduled'
  | 'confirmed'
  | 'completed'
  | 'cancelled'
  | 'no_show'

/** Agendamento (tabela appointments, migration 026). Na Fase 2 é sempre criado por UI (source = 'manual'); agendamento conversacional pela IA fica pra Fase 3. */
export type Appointment = {
  id: string
  org_id: string
  unit_id: string
  customer_id: string
  service_id: string | null
  employee_id: string | null
  resource_id: string | null
  starts_at: string
  ends_at: string
  status: AppointmentStatus
  cancelled_at: string | null
  cancellation_reason: string | null
  source: string
  notes: string | null
  /** endereço onde o serviço será prestado (serviços de campo) — migration 030. Pré-preenchido com customers.address. */
  address: string | null
  /** null = agendamento único; ocorrência de série recorrente (migration 032, tipos ampliados na 035). Cada ocorrência é uma linha real nesta tabela. */
  recurrence: 'weekly' | 'biweekly' | 'monthly' | 'custom' | null
  /** une as ocorrências da mesma série recorrente (migration 032) */
  recurrence_group_id: string | null
  /** só usado quando recurrence === 'custom' — dias da semana atendidos (migration 035) */
  recurrence_days: Weekday[] | null
  /** chave `price` = valor combinado deste atendimento (sobrepõe services.price no Concluir → service_records) */
  custom_fields: Record<string, unknown>
  /** preenchidos pelos templates automáticos de comunicação (sub-etapa 5/7 da Fase 2) */
  confirmation_sent_at: string | null
  reminder_sent_at: string | null
  /** quando o aviso "estamos a caminho" foi enviado (migration 030) */
  on_my_way_sent_at: string | null
  /** null = ainda não notificado para o horário atual; reagendar reseta para null (permite notificar de novo a cada reagendamento). */
  rescheduled_notified_at: string | null
  cancelled_notified_at: string | null
  no_show_notified_at: string | null
  /** Número da ordem de serviço da contratante (ex.: Mawi/360) — migration 056, Fase A. */
  service_order_number: string | null
  /** URL pública (bucket service-orders) do arquivo original da ordem, PDF ou foto. */
  service_order_file_url: string | null
  service_order_file_name: string | null
  /** Resumo em português gerado por IA (visão) a partir do anexo — uso interno do técnico (Portal do Funcionário), bônus, pode ficar null. */
  service_order_summary_pt: string | null
  /** Texto do "Scope Of Work" em INGLÊS (migration 060) — usado no PDF final (Sign Off Sheet) que vai pro cliente, nunca em português. Distinto de service_order_summary_pt. */
  service_order_scope_en: string | null
  /** Status da ORDEM (distinto de `status`, que é o do agendamento): pending = nada registrado; completed = executado e assinado; quote = visita de orçamento. */
  service_order_status: 'pending' | 'completed' | 'quote'
  service_order_signed_by: string | null
  service_order_signed_at: string | null
  /** URL pública (bucket service-orders) da assinatura desenhada por toque pelo gerente da loja (migration 058). */
  service_order_signature_url: string | null
  /** Só relevante quando service_order_status = 'quote'. */
  service_order_part_purchase_link: string | null
  /** Material/valor só fazem sentido quando service_order_status = 'quote' (migration 057). */
  service_order_material_description: string | null
  service_order_material_value: number | null
  /** Estimativa de horas, preenchível independente do status (migration 057). */
  service_order_hours_needed: number | null
  /** Resumo do trabalho efetivamente executado, distinto do escopo originalmente solicitado. */
  service_order_completion_summary: string | null
  /** Cotação estruturada por IA (migration 082, Portal 360) a partir de service_order_material_description — inglês vai pro cliente final, português é só conferência interna da 360. */
  service_order_quote_description_en: string | null
  service_order_quote_description_pt: string | null
  /** kind ausente/'service' = foto do atendimento sem distinção antes/depois (fotos salvas antes da migration 061); 'before'/'after' = escolhido pelo técnico no Portal do Funcionário (Portal 360 agrupa por isso); 'material_invoice' = nota fiscal de compra de material. Campo dentro do jsonb, sem migration nova. */
  service_order_photos: { url: string; uploaded_at: string; kind?: 'before' | 'after' | 'service' | 'material_invoice' | 'video' }[]
  /** Viagem/check-in/fim com GPS (migration 091) — preenchidos só pelo técnico marcado com requires_checkin. */
  trip_started_at: string | null
  trip_start_lat: number | null
  trip_start_lng: number | null
  trip_start_accuracy_m: number | null
  checked_in_at: string | null
  checkin_lat: number | null
  checkin_lng: number | null
  checkin_accuracy_m: number | null
  work_ended_at: string | null
  work_end_lat: number | null
  work_end_lng: number | null
  work_end_accuracy_m: number | null
  /** Dia (sem hora) pedido pela 360 ao anexar pelo Portal 360 (migration 061) — null fora desse fluxo. Ver comentário da coluna no banco. */
  service_order_requested_date: string | null
  /** Campos do "Sign Off Sheet" fixo da 360 (migration 059) — só o admin preenche, pré-preenchidos pela extração por IA. Ver lib/service-orders/pdf.ts. */
  service_order_client_po: string | null
  service_order_priority: string | null
  service_order_order_type: string | null
  service_order_ivr_pin: string | null
  /** Nome/código do local (ex.: "PB - Tanger - Loc # 6800"), distinto de `address` (o endereço completo). */
  service_order_location_name: string | null
  service_order_location_phone: string | null
  service_order_issuer_name: string | null
  service_order_issuer_email: string | null
  created_at: string
  updated_at: string
}

export type ServiceRecordPaymentStatus = 'pending' | 'partial' | 'paid'

/**
 * Serviço executado (tabela service_records, migration 030): "esse
 * profissional fez esse serviço nesse dia, cobramos X e devemos Y a ele".
 * Folha operacional, não folha de pagamento fiscal.
 */
export type ServiceRecord = {
  id: string
  org_id: string
  unit_id: string
  /** agendamento de origem quando o lançamento veio de "Concluir" no calendário; único quando presente */
  appointment_id: string | null
  employee_id: string | null
  customer_id: string | null
  service_id: string | null
  /** dia da execução (date, sem hora) */
  service_date: string
  description: string | null
  /** valor cobrado do cliente final */
  amount_charged: number | null
  /** valor a pagar ao profissional */
  amount_due: number | null
  payment_status: ServiceRecordPaymentStatus
  /** total já pago ao profissional — sempre SUM(service_record_payments.amount) deste lançamento (migration 055), derivado por trigger, nunca escrito direto */
  amount_paid_to_employee: number
  paid_at: string | null
  /** fatura (individual ou consolidada) que já cobriu este lançamento — null = avulso pendente de fatura */
  invoice_id: string | null
  /** vencimento da ordem (migration 102): data de envio/cobrança da invoice, definida ao finalizar */
  due_date?: string | null
  created_at: string
  updated_at: string
}

/**
 * Ledger append-only de pagamentos à equipe por lançamento (tabela
 * service_record_payments, migration 055) — uma linha por transação
 * (amount positivo = pagamento, negativo = estorno/correção). Nunca
 * editado nem deletado; é a fonte de verdade de "quando e quanto foi
 * pago" por trás do rollup em service_records.amount_paid_to_employee.
 */
export type ServiceRecordPayment = {
  id: string
  org_id: string
  unit_id: string
  service_record_id: string
  amount: number
  note: string | null
  created_at: string
}

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'cancelled' | 'consolidated'

/** Item de origem de uma fatura consolidada (migration 045) — detalhamento exibido ao cliente. */
export type ConsolidatedInvoiceItem = {
  invoice_id: string
  invoice_number: string
  description: string
  amount: number
  due_date: string | null
}

/** Fatura/recibo enviado por e-mail ao cliente final (tabela invoices, migration 030). Sem gateway de pagamento nesta fase. */
export type Invoice = {
  id: string
  org_id: string
  unit_id: string
  customer_id: string
  service_record_id: string | null
  /** gerado pela aplicação (ex.: INV-0007); único por unidade */
  invoice_number: string
  description: string
  amount: number
  /** BRL | USD, derivada do idioma da unidade na criação */
  currency: string
  due_date: string | null
  /** mês operacional (dia 1) ao qual a fatura pertence na tela de Operação — migration 052, ver comentário lá para due_date/created_at não servirem */
  reference_month: string
  status: InvoiceStatus
  sent_to_email: string | null
  sent_to_phone: string | null
  sent_at: string | null
  paid_at: string | null
  /** texto livre incluído no e-mail (ex.: instruções de pagamento) */
  notes: string | null
  /** preenchido quando esta fatura foi somada a outras (status='consolidated') — aponta para a fatura nova */
  consolidated_into_id: string | null
  /** preenchido só na fatura consolidada (a nova) — detalhamento das faturas originais */
  consolidated_items: ConsolidatedInvoiceItem[] | null
  created_at: string
  updated_at: string
}

export type WaitlistStatus = 'waiting' | 'notified' | 'converted' | 'removed'

/** Entrada de lista de espera (tabela waitlist_entries, migration 026). Sem matching automático nesta fase — status muda por ação humana na UI. */
export type WaitlistEntry = {
  id: string
  org_id: string
  unit_id: string
  customer_id: string
  service_id: string | null
  preferred_notes: string | null
  /** Data/hora que o cliente gostaria de ser atendido (migration 028) — âncora, não um slot reservado. */
  preferred_starts_at: string | null
  status: WaitlistStatus
  notified_at: string | null
  created_at: string
  updated_at: string
}

export type ConversationChannel = 'whatsapp' | 'email' | 'sms'
export type ConversationDirection = 'outbound' | 'inbound'
export type ConversationStatus = 'sent' | 'delivered' | 'read' | 'failed'

export type Conversation = {
  id: string
  lead_id: string
  unit_id: string
  channel: ConversationChannel
  direction: ConversationDirection
  content: string
  template_key: string | null
  external_message_id: string | null
  status: ConversationStatus
  sent_at: string
  created_at: string
}

export type AttachmentKind = 'pdf' | 'link' | 'image'

/**
 * Biblioteca de materiais da organização (migration 036, generalizada na
 * migration 062): PDFs/imagens (upload no Storage) ou links que o cliente
 * cadastra, cada um com uma instrução de quando usar e a lista de
 * funcionários que podem enviá-lo — o funcionário de IA decide sozinho na
 * conversa se manda (ver lib/attachments.ts, lib/conversation-engine.ts,
 * lib/receptionist/engine.ts, lib/recruiter/screening-engine.ts).
 */
export type EmployeeAttachment = {
  id: string
  org_id: string
  /** null = vale para toda a organização, não só uma unidade (migration 062). */
  unit_id: string | null
  /** agent_configs.agent_type dos funcionários com acesso a este material (ex.: ['sdr', 'receptionist']). */
  applicable_employees: string[]
  kind: AttachmentKind
  title: string
  usage_instructions: string
  file_url: string
  file_name: string | null
  /** Texto extraído do PDF por IA no upload (migration 063, lib/attachments.ts) — null para kind != pdf ou quando a extração falhou/nunca rodou. */
  extracted_text: string | null
  is_active: boolean
  created_at: string
  updated_at: string
}

export type ProspectingJobStatus = 'pending' | 'running' | 'done' | 'failed'

export type ProspectingJob = {
  id: string
  unit_id: string
  city: string
  state: string
  keywords: string[]
  status: ProspectingJobStatus
  total_found: number
  total_new: number
  error_message: string | null
  started_at: string | null
  finished_at: string | null
  created_at: string
}

/**
 * Modo de uso do Alizo (migration 032):
 *   digital_employees — só os funcionários digitais (CRM, RH, Tráfego), o modelo atual;
 *   full_management   — sistema completo de gestão de empresa de serviços
 *                       (Clientes/Agenda/Financeiro no centro da experiência).
 */
export type ManagementMode = 'digital_employees' | 'full_management'

export type Organization = {
  id: string
  name: string
  slug: string
  plan: string
  plan_id: string | null
  monthly_fee: number | null
  billing_day: number
  is_active: boolean
  owner_email: string | null
  /** true só para organizações clientes/franquias da Smarter Estágios — controla se o sourcing usa a API de parceiros da Smarter (lib/recruiter/smarter-api.ts). */
  is_smarter_partner: boolean
  /** true só pra Mawi Pro (migration 083) — libera o item de menu e as telas/rotas da integração Facil-IT (360), específica desse cliente. */
  facilit_integration_enabled: boolean
  /** Chave do segmento de negócio (ver lib/verticals/catalog.ts), migration 025. Null = ainda não definido. */
  vertical_key: string | null
  /** Como o cliente usa o Alizo (migration 032), escolhido na configuração guiada. Null = não escolheu ainda (tratado como digital_employees). */
  management_mode: ManagementMode | null
  /** Ficha da empresa COMPARTILHADA entre todos os AI Employees da organização (migration 025). Distinta de agent_configs.business_profile. */
  business_profile: Record<string, unknown>
  /** Ciclo de vida de cobrança (migration 065) — independente da criação de conta, que nunca é bloqueada por isso. Atualizado pelos webhooks de pagamento (lib/payments/*). */
  billing_status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'grace_period'
  billing_provider: string | null
  billing_provider_customer_ref: string | null
  billing_provider_subscription_ref: string | null
  /** Existem desde a migration 20260714000010 (fluxo Super Admin de desativação manual) — reaproveitados pelo cancelamento self-service do cliente (app/api/billing/cancel), que só grava aqui, nunca mexe em is_active. */
  cancelled_at: string | null
  cancellation_reason: string | null
  created_at: string
  updated_at: string
}
