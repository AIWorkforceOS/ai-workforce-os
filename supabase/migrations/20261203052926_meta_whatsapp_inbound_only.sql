-- Canal oficial Meta WhatsApp Cloud API, limitado a atendimento receptivo.
-- A credencial de servidor permanece exclusivamente nas variáveis da Alizo;
-- o banco guarda apenas os identificadores não secretos do WABA/número.

alter table public.units
  add column if not exists whatsapp_provider text not null default 'evolution',
  add column if not exists meta_whatsapp_waba_id text,
  add column if not exists meta_whatsapp_phone_number_id text,
  add column if not exists meta_whatsapp_display_phone text,
  add column if not exists meta_whatsapp_access_token_encrypted text;

alter table public.units
  drop constraint if exists units_whatsapp_provider_check;

alter table public.units
  add constraint units_whatsapp_provider_check
  check (whatsapp_provider in ('evolution', 'meta_cloud'));

create unique index if not exists units_meta_whatsapp_phone_number_uidx
  on public.units(meta_whatsapp_phone_number_id)
  where meta_whatsapp_phone_number_id is not null;

-- Janela de atendimento aberta exclusivamente por uma mensagem recebida.
-- É uma trava no servidor: sem linha vigente, a Cloud API não envia texto.
create table if not exists public.meta_whatsapp_service_windows (
  unit_id uuid not null references public.units(id) on delete cascade,
  customer_phone text not null,
  last_inbound_at timestamptz not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (unit_id, customer_phone)
);

create index if not exists meta_whatsapp_service_windows_expiry_idx
  on public.meta_whatsapp_service_windows(expires_at);

alter table public.meta_whatsapp_service_windows enable row level security;

-- Não há acesso pelo navegador. Webhook e motor de mensagens usam service role.
revoke all on table public.meta_whatsapp_service_windows from anon, authenticated;
grant all on table public.meta_whatsapp_service_windows to service_role;

comment on table public.meta_whatsapp_service_windows is
  'Janela de 24h iniciada pelo consumidor; bloqueia mensagens oficiais fora do atendimento receptivo.';
