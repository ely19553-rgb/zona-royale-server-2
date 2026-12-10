# Zona Royale — Servidor Público Multiplayer

Servidor Node.js + Socket.IO para salas públicas e partidas rápidas do Zona Royale.
O acesso não exige conta ou senha para salas públicas. Compatível com Android e navegadores que suportam Socket.IO.

## Recursos
- Salas públicas por padrão; salas privadas apenas quando `private: true`.
- Lista pública em tempo real e endpoints `/api/servers`, `/api/rooms` e `/health`.
- Criação, entrada por código, saída e transferência de liderança.
- Lobby com nomes e campos opcionais de aparência/skins enviados pelo cliente.
- Contagem regressiva e início pelo líder.
- Matchmaking rápido que coloca os dois jogadores na mesma sala Socket.IO.
- Sincronização básica de posição/direção pelo evento `movimento`.
- Compatibilidade com WebSocket e fallback HTTP long-polling, útil em redes móveis.
- Limites básicos contra excesso de eventos.

## Publicar no Render
1. Envie a pasta `zona-royale-server` para um repositório GitHub.
2. No Render, crie um **Web Service** conectado ao repositório.
3. Runtime: Node. Build Command: `npm install`. Start Command: `npm start`.
4. Defina `SERVER_REGION=Brasil` (opcional). Use a porta fornecida automaticamente pelo Render.
5. Após publicar, teste `https://SEU-ENDERECO/health` e `https://SEU-ENDERECO/api/servers`.
6. Configure o cliente Zona Royale para conectar ao endereço HTTPS gerado, usando Socket.IO.

## Importante
- Este código é o backend; ainda precisa ser publicado em uma hospedagem para ficar acessível pela internet. Nenhum endereço público está ativo até o deploy.
- O cliente HTML precisa apontar para a URL publicada. A decisão do projeto é manter o HTML original separado; portanto, não foi alterado aqui.
- Salas e partidas ficam em memória: reiniciar/suspender a instância encerra as salas. Para produção contínua, use instância sempre ativa e depois adicione Redis/banco de dados.
- A sincronização atual cobre lobby e movimento básico, não combate autoritativo, tiros, dano, inventário ou persistência.
- Campos de skin são aceitos quando o cliente os envia, mas o HTML atual pode precisar de integração posterior para enviar e desenhar essas skins.
