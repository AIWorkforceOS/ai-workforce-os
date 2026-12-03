# WhatsApp oficial da Meta — atendimento receptivo

## Regra de produto

Este canal é exclusivo para atendimento iniciado pelo consumidor. A Alizo:

- recebe texto, imagem e áudio pelo webhook oficial;
- abre uma janela de atendimento de 24 horas quando o consumidor escreve;
- permite respostas em texto somente enquanto essa janela estiver vigente;
- não implementa templates, campanhas, prospecção ou primeiro contato na Cloud API;
- mantém Evolution como alternativa separada durante a transição.

Essa proteção é validada no servidor, não apenas escondida na tela.

## Meta for Developers

1. Use o app **Alizo Mensagens** e uma configuração de Embedded Signup para WhatsApp.
2. Cadastre o domínio permitido `https://www.alizoai.com/` no SDK JavaScript.
3. Configure o webhook em `https://www.alizoai.com/api/webhooks/whatsapp/meta`.
4. Use em `Verify token` exatamente o valor de `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN`.
5. Assine o campo `messages` da conta de WhatsApp.
6. Depois de validar domínio, política, exclusão de dados e configuração, publique o app.

## Variáveis de produção

- `META_APP_ID`
- `META_APP_SECRET`
- `META_WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID`
- `META_WHATSAPP_WEBHOOK_VERIFY_TOKEN`
- `META_CREDENTIALS_ENCRYPTION_KEY` — 32 bytes em base64 ou 64 caracteres hex
- `META_GRAPH_API_VERSION` — atualmente `v27.0`

`META_APP_SECRET`, `META_CREDENTIALS_ENCRYPTION_KEY` e as credenciais geradas para cada cliente nunca podem ser expostas no navegador.

## Banco e deploy

1. Aplicar `20261203052926_meta_whatsapp_inbound_only.sql` no Supabase.
2. Configurar as variáveis somente no servidor de produção.
3. Fazer novo deploy.
4. No painel de uma unidade, clicar em **Conectar WhatsApp oficial** e concluir o fluxo da Meta.
5. Enviar uma mensagem de outro telefone para o número conectado.
6. Confirmar que a mensagem chega, a IA responde e o painel mostra `meta_cloud` conectado.
7. Confirmar que uma tentativa de primeiro contato sem mensagem prévia é bloqueada.

## Observação sobre preço

A Alizo não usa templates pagos neste canal. A política e os preços da Meta podem mudar; portanto “sem custo” significa que o produto está limitado ao atendimento receptivo gratuito nas regras vigentes, não uma garantia comercial permanente da Meta.
