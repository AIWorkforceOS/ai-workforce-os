-- O produto já usa whatsapp_connection_mode (economy/official_requested/official).
-- Remove a coluna intermediária criada durante a implantação do Embedded Signup,
-- evitando duas fontes de verdade para o mesmo canal.
alter table public.units
  drop constraint if exists units_whatsapp_provider_check,
  drop column if exists whatsapp_provider;

comment on column public.units.meta_whatsapp_access_token_encrypted is
  'Credencial individual do Embedded Signup cifrada com AES-256-GCM; somente o servidor possui a chave de decifragem.';
