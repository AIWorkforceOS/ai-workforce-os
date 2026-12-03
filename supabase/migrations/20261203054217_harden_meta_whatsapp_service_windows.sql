-- O banco de produção já possuía o índice equivalente
-- units_meta_whatsapp_phone_number_id_key de uma tentativa anterior.
drop index if exists public.units_meta_whatsapp_phone_number_uidx;

-- A tabela continua exclusivamente server-side. A policy explícita mantém
-- fail-closed para clientes e também elimina ambiguidade nos advisors.
drop policy if exists meta_whatsapp_service_windows_deny_clients
  on public.meta_whatsapp_service_windows;
create policy meta_whatsapp_service_windows_deny_clients
  on public.meta_whatsapp_service_windows
  for all
  to anon, authenticated
  using (false)
  with check (false);
