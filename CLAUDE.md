# Plataforma Aritana

## Página de atualizações (sempre manter em dia)

A Aritana acompanha o que foi entregue e o que está pendente em
https://clientes.wideic.com/aritana/atualizacoes/ (fonte: `docs/atualizacoes/`).

- A página lê `docs/atualizacoes/atualizacoes.json` direto do GitHub (branch main), então basta
  atualizar esse arquivo e dar push; não precisa mexer no servidor.
- A cada entrega: acrescente os itens no dia certo de `entregas` (cria o dia se não existir),
  em linguagem de usuário (o que mudou e onde fica), com uma das áreas já usadas.
- Pendência resolvida sai de `pendencias` e vira item em `entregas`. Pendência nova entra com
  `quem` (Wide, Aritana, Contabilidade ou Jurídico) e `situacao` ("aguardando" ou "em andamento").
- Atualize `atualizadoEm`.
- Só se mudar `index.html` ou o logo é preciso copiar a pasta de novo para o servidor.
