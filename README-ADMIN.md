# Central Administrativa — Zona Royale

Este pacote adiciona uma primeira versão funcional da Central Administrativa ao servidor multiplayer existente, preservando os eventos Socket.IO já usados pelo jogo.

## O que está incluído
- Painel web em `/admin` (tema claro).
- Login com cookie HttpOnly, SameSite Strict e sessão de 8 horas.
- Perfis `owner`, `admin` e `moderator`, validados no backend.
- Apenas `owner` cria acessos de administrador/moderador.
- Dashboard com jogadores/salas em tempo real e contadores do banco.
- Consulta de jogadores online e salas.
- Denúncias persistidas e fluxo de status.
- Registro de punições e histórico de auditoria.
- Equipe e ativação/desativação de acessos (somente proprietário).
- PostgreSQL para persistência.

## Arquivos
Substitua no repositório do servidor os arquivos `server.js` e `package.json` pelos deste pacote e adicione `admin-api.js` e a pasta `admin/`.

## Variáveis de ambiente no Render
Configure no serviço Node:

- `DATABASE_URL`: URL de conexão de um PostgreSQL persistente.
- `ADMIN_JWT_SECRET`: segredo aleatório forte, com pelo menos 32 caracteres.
- `OWNER_EMAIL`: e-mail para a conta inicial do proprietário.
- `OWNER_PASSWORD`: senha inicial forte com pelo menos 12 caracteres.
- `OWNER_NAME`: nome exibido do proprietário (opcional).
- `NODE_ENV`: `production`.
- `PGSSL`: `true` somente se o provedor exigir SSL para PostgreSQL.

Não coloque senhas ou segredos dentro de arquivos HTML, GitHub ou no código-fonte. Cadastre-os em Environment no Render. Gere `ADMIN_JWT_SECRET` com um gerador seguro de senhas/segredos.

A conta de proprietário é criada automaticamente apenas se ainda não existir um proprietário. Depois de criada, trocar `OWNER_PASSWORD` no Render não redefine a senha já armazenada.

## Endereço
Depois de publicar no mesmo serviço que hospeda a API, acesse `https://SEU-DOMINIO/admin`.
O endereço desejado `admin.zonaroyale.com` exige configurar o domínio personalizado/DNS no provedor e apontá-lo para o serviço. O painel usa a mesma origem da API para evitar problemas de cookies entre domínios.

## Limitações importantes desta primeira etapa
- O servidor atual não possui autenticação de conta permanente para jogadores. A lista de jogadores usa IDs temporários de conexão Socket.IO.
- Punições são registradas no PostgreSQL, mas ainda não bloqueiam automaticamente o acesso ao jogo. Para isso, o cliente e o servidor precisam compartilhar um ID permanente de conta, e a verificação de banimento deve ocorrer na conexão/autenticação.
- Denúncias podem ser recebidas por `POST /api/admin/reports`; a integração de um botão de denúncia no jogo é uma etapa posterior.
- O contador de salas/jogadores reflete a instância atual. As salas do multiplayer continuam em memória, como no servidor original.
- Antes de usar em produção com jogadores reais, recomenda-se configurar backup do PostgreSQL, domínio HTTPS e revisar limites de requisição/monitoramento.

## Rotas principais
- `GET /admin`
- `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/me`
- `GET /api/admin/dashboard`, `/players`, `/rooms`
- `GET/POST /api/admin/staff` e `PATCH /api/admin/staff/:id/active`
- `GET /api/admin/reports`, `POST /api/admin/reports`, `PATCH /api/admin/reports/:id`
- `GET/POST /api/admin/bans`
- `GET /api/admin/audit`
