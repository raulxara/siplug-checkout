# Ativação das proteções da API

- Configure TRUSTED_HOSTS com a lista exata de hosts da API, separados por vírgulas, sem esquemas, portas ou caminhos. Inclua o nome interno usado pela SharePlug e pelo monitoramento. Fora do desenvolvimento e dos testes, o padrão é o host de APP_URL.
- Termine HTTPS no proxy e preserve o Host válido. Aplique limites também no proxy, por IP de origem. Dimensione API_REQUESTS_PER_MINUTE (600 por padrão) para o tráfego agregado, inclusive chamadas entre serviços. Um proxy pode concentrar vários clientes em um IP.
- Antes do deploy, confirme em homologação o acesso da SharePlug, a rejeição de hosts não autorizados e os limites. Monitore erros 4xx/5xx e 429 sem registrar credenciais, cabeçalhos de autorização ou corpos de requisição.

O Checkout exige TRUSTED_HOSTS ou APP_URL ao iniciar fora de dev/teste. A contagem usa o endereço da conexão e é compartilhada pelo Redis em produção. WEBHOOK_REQUESTS_PER_MINUTE limita os retornos por IP separadamente (180 por padrão). O corpo dos retornos deve ser JSON de até 1 MiB. Reenvie um evento válido em homologação e confira que não houve efeito duplicado.

## Provedores

- PayPal exige o identificador de inscrição do webhook da credencial (paypalWebhookId ou webhookId), inclusive no sandbox. A confirmação ocorre pela API do PayPal.
- Mercado Pago exige o segredo de assinatura e data.id na URL correspondente ao recurso. Preserve a query ao encaminhar notificações. A aplicação consulta o pagamento no provedor. A rota de simulação foi desativada.
- Stripe exige o segredo do endpoint. Preserve o corpo original, sem reformatar ou comprimir. A rota legada de gateways aceita apenas Stripe e encaminha ao mesmo processamento.
- PagBank exige assinatura em produção. No sandbox um aviso sem assinatura apenas dispara a verificação independente do recurso.
- Sincronize os relógios dos servidores. A janela para o horário de entrega de Stripe, PayPal e Mercado Pago é de cinco minutos. Verifique os reenvios legítimos de cada provedor antes de publicar. Confira pagamentos pendentes por conciliação se houver falhas.

Referências de integração: [PayPal](https://developer.paypal.com/api/rest/webhooks/rest/), [Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/wallet-connect/notifications) e [Stripe](https://docs.stripe.com/webhooks/signature).

## Operação e rotação

Em produção defina NODE_ENV=production e RATE_LIMIT_REDIS_URL com uma URI rediss autenticada de um cofre. O processo exige TLS e senha. Instale o novo lockfile com npm ci, gere o Prisma, compile e use somente as dependências de produção na imagem final. O cliente usa script atômico com INCR, TTL e EXPIRE. Autorize EVAL e esses comandos apenas no prefixo siplug:checkout:limits:v1:*. Em indisponibilidade a API responde 503, inclusive durante a conexão inicial. Use monitoramento de prontidão com tolerância ao início e não reinicie todas as réplicas por uma falha do cache. Em desenvolvimento o padrão é memória, ou RATE_LIMIT_STORE=redis com a URL de teste.

No Compose de desenvolvimento, db.private.env contém MYSQL_PASSWORD e MYSQL_ROOT_PASSWORD. Em outra máquina, crie o arquivo a partir do cofre antes de iniciar o Compose. A geração do Prisma não exige executar migrações.

Use sh tools/security-preflight.sh na raiz antes de cada publicação. A verificação por padrões do índice e do Compose complementa o exame do histórico e a auditoria das dependências. Mantenha os arquivos *.private.env fora do Git com acesso apenas ao operador. O Compose atual serve ao desenvolvimento. Não o publique diretamente. A restrição das portas para 127.0.0.1 só entra em vigor na recriação dos contêineres.
