# Monitor financeiro internacional + Telegram

Bot que acompanha o dólar e o euro em real e envia o relatório pelo Telegram, com gráfico e planilha Excel. Roda no Google Apps Script: é gratuito e não depende de um computador ligado.

<p align="center">
  <img src="docs/telegram.gif" width="420" alt="Conversa com o bot: conversão de 50 euros e relatório com cotação, gráfico e planilha">
</p>

Gravação do bot em uso. A espera entre o comando e a resposta, de até um minuto, foi encurtada.

## O que ele faz

- Coleta as cotações a cada hora e guarda o histórico em uma planilha do Google
- Envia o relatório diário ao meio-dia (horário de São Paulo)
- Envia o relatório semanal na sexta-feira para um canal, onde só os administradores publicam
- Avisa quando a moeda chega a um valor escolhido

## Comandos

| Comando | Resposta |
|---|---|
| `/agora` | Cotação, gráfico e Excel na hora |
| `/revisao` | Médias dos últimos 7 dias |
| `/planilha` | Histórico em Excel (resumo diário e coletas) |
| `/converter 100 usd` | Conversão para reais |
| `/alvo usd 5.20` | Cria um alerta |
| `/alvos` | Lista os alertas (`/alvos limpar` apaga) |
| `/limpar` | Apaga o histórico, com confirmação |
| `/ajuda` | Lista de comandos |

## Tecnologias

Google Apps Script · Google Sheets · Telegram Bot API · AwesomeAPI (com open.er-api.com como reserva)

## Como instalar

1. Crie um bot no [@BotFather](https://t.me/BotFather).
2. Em [script.google.com](https://script.google.com), crie um projeto e cole o conteúdo de `Codigo.gs`.
3. Em **Configurações do projeto > Propriedades do script**, crie `TELEGRAM_TOKEN` com o token do bot.
4. Execute a função `instalar` e autorize o acesso.
5. O registro de execução mostra um código. Envie `/start CODIGO` ao bot: a partir daí, só a sua conta o controla.
6. Para o relatório semanal, crie um canal e adicione o bot como administrador.

## Backup

O histórico é copiado toda sexta-feira, e também antes de um `/limpar`, para a planilha "Monitor financeiro - backup". No editor, `testarBackup` faz e confere a cópia, `restaurar` traz de volta a cópia semanal e `restaurarAntesDeLimpar` desfaz a última limpeza.

## Segurança

O token fica apenas nas propriedades do script, nunca no código. O bot ignora comandos de outras contas.

## Autor

Vitor Mota
