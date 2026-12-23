/**
 * Monitor financeiro: dólar e euro em reais, no Telegram.
 * Roda no Google Apps Script (gratuito, sem computador ligado).
 * O token do bot fica em Configurações do projeto > Propriedades do script > TELEGRAM_TOKEN.
 */
var FUSO = 'America/Sao_Paulo';
var HORA_DIARIA = 12;      // relatório diário a partir deste horário
var DIA_SEMANAL = 5;       // 1 = segunda ... 5 = sexta
var ABA = 'historico';

var AJUDA = [
  'Comandos:',
  '/agora - cotação e relatório agora',
  '/revisao - médias dos últimos 7 dias',
  '/planilha - arquivo Excel com o histórico',
  '/converter 100 usd - converte para reais',
  '/alvo usd 5.20 - avisa quando chegar ao valor',
  '/alvos - lista os alertas (/alvos limpar apaga)',
  '/limpar - apaga o histórico (pede confirmação)',
  '/ajuda - esta lista'
].join('\n');

// ---------- instalação (executar uma vez no editor) ----------

function instalar() {
  var p = props();
  if (!p.getProperty('TELEGRAM_TOKEN')) {
    throw new Error('Crie antes a propriedade TELEGRAM_TOKEN em Configurações do projeto.');
  }
  planilha();
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('tique').timeBased().everyMinutes(1).create();
  telegram('deleteWebhook', {});
  telegram('setMyCommands', { commands: JSON.stringify([
    { command: 'agora', description: 'Relatório agora' },
    { command: 'revisao', description: 'Médias da última semana' },
    { command: 'planilha', description: 'Histórico em Excel' },
    { command: 'converter', description: 'Ex.: /converter 100 usd' },
    { command: 'alvo', description: 'Ex.: /alvo usd 5.20' },
    { command: 'alvos', description: 'Lista os alertas' },
    { command: 'limpar', description: 'Apaga o histórico' },
    { command: 'ajuda', description: 'Lista de comandos' }
  ]) });
  if (!p.getProperty('DONO')) {
    var codigo = p.getProperty('CODIGO') || String(Math.floor(100000 + Math.random() * 900000));
    p.setProperty('CODIGO', codigo);
    Logger.log('Abra o seu bot no Telegram e envie:  /start ' + codigo);
  }
  Logger.log('Instalado.');
}

// ---------- ciclo de 1 minuto ----------

function tique() {
  var trava = LockService.getScriptLock();
  if (!trava.tryLock(1000)) return;
  try {
    lerMensagens();
    coletarSeNecessario();
    enviarAgendados();
  } catch (e) {
    avisarErro(e);
  } finally {
    trava.releaseLock();
  }
}

function lerMensagens() {
  var p = props();
  var offset = Number(p.getProperty('OFFSET') || 0);
  var updates = telegram('getUpdates', { offset: String(offset), timeout: '0' });
  updates.forEach(function (u) {
    // grava antes de tratar: uma mensagem com erro não é repetida para sempre
    p.setProperty('OFFSET', String(u.update_id + 1));
    tratar(u);
  });
}

function tratar(u) {
  var p = props();
  var dono = p.getProperty('DONO');

  // o dono adicionou o bot a um grupo ou canal: passa a ser o destino semanal
  var m = u.my_chat_member;
  if (m) {
    var entrou = m.new_chat_member.status === 'member' || m.new_chat_member.status === 'administrator';
    if (entrou && m.chat.type !== 'private' && String(m.from.id) === dono) {
      p.setProperty('GRUPO', String(m.chat.id));
      enviar(dono, 'Os relatórios semanais irão para "' + m.chat.title + '".');
    }
    return;
  }

  var msg = u.message;
  if (!msg || !msg.text || msg.text.charAt(0) !== '/') return;
  var partes = msg.text.trim().split(/\s+/);
  var cmd = partes[0].split('@')[0].toLowerCase();
  var chat = String(msg.chat.id);
  var autor = String(msg.from.id);

  if (!dono) {
    if (cmd === '/start' && msg.chat.type === 'private' && partes[1] === p.getProperty('CODIGO')) {
      p.setProperty('DONO', autor);
      p.deleteProperty('CODIGO');
      enviar(chat, 'Pronto, agora só você controla este bot.\n\n' + AJUDA);
    }
    return;
  }
  if (autor !== dono) return; // só o dono comanda

  if (cmd === '/agora') {
    var c = cotar();
    registrar(c);
    relatorio(chat, 'Cotação agora', 1, c);
  } else if (cmd === '/revisao' || cmd === '/semana') {
    relatorio(chat, 'Revisão dos últimos 7 dias', 7);
  } else if (cmd === '/planilha') {
    enviarPlanilha(chat);
  } else if (cmd === '/converter') {
    converter(chat, partes[1], partes[2]);
  } else if (cmd === '/alvo') {
    criarAlvo(chat, partes[1], partes[2]);
  } else if (cmd === '/alvos') {
    if (partes[1] === 'limpar') { p.deleteProperty('ALVOS'); enviar(chat, 'Alertas apagados.'); }
    else listarAlvos(chat);
  } else if (cmd === '/limpar' || cmd === '/limpa') {
    if (partes[1] === 'confirmar') {
      backup('antes_de_limpar');
      var aba = planilha().getSheetByName(ABA);
      if (aba.getLastRow() > 1) aba.deleteRows(2, aba.getLastRow() - 1);
      enviar(chat, 'Histórico apagado. Ficou uma cópia no backup.');
    } else {
      enviar(chat, 'Isso apaga todo o histórico. Para confirmar, envie /limpar confirmar');
    }
  } else {
    enviar(chat, AJUDA);
  }
}

// ---------- cotações e histórico ----------

function cotar() {
  try {
    var j = buscarJson('https://economia.awesomeapi.com.br/json/last/USD-BRL,EUR-BRL');
    return validar({ usd: Number(j.USDBRL.bid), eur: Number(j.EURBRL.bid), fonte: 'AwesomeAPI' });
  } catch (e) {
    var r = buscarJson('https://open.er-api.com/v6/latest/USD').rates;
    return validar({ usd: Number(r.BRL), eur: Number(r.BRL) / Number(r.EUR), fonte: 'open.er-api (diária)' });
  }
}

function validar(c) {
  if (!(c.usd > 0) || !(c.eur > 0)) throw new Error('Cotação inválida');
  return c;
}

function buscarJson(url) {
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode());
  return JSON.parse(r.getContentText());
}

function planilha() {
  var p = props();
  var id = p.getProperty('PLANILHA');
  if (id) return SpreadsheetApp.openById(id);
  var ss = SpreadsheetApp.create('Monitor financeiro - histórico');
  var aba = ss.getSheets()[0];
  aba.setName(ABA);
  aba.appendRow(['data_hora', 'dolar', 'euro', 'fonte']);
  p.setProperty('PLANILHA', ss.getId());
  return ss;
}

function registrar(c) {
  planilha().getSheetByName(ABA).appendRow([new Date(), c.usd, c.eur, c.fonte]);
  props().setProperty('ULTIMA_HORA', formatar(new Date(), 'yyyy-MM-dd HH'));
  verificarAlvos(c);
}

function coletarSeNecessario() {
  if (props().getProperty('ULTIMA_HORA') === formatar(new Date(), 'yyyy-MM-dd HH')) return;
  registrar(cotar());
}

function historico() {
  var v = planilha().getSheetByName(ABA).getDataRange().getValues();
  return v.slice(1).map(function (l) {
    return { data: new Date(l[0]), usd: Number(l[1]), eur: Number(l[2]), fonte: l[3] };
  });
}

/** Média, mínima e máxima por dia, dos últimos `dias` dias (hoje incluído). */
function porDia(linhas, dias) {
  var limite = dias ? formatar(new Date(Date.now() - (dias - 1) * 86400000), 'yyyy-MM-dd') : '';
  var mapa = {};
  linhas.forEach(function (l) {
    var k = formatar(l.data, 'yyyy-MM-dd');
    if (k < limite) return;
    (mapa[k] = mapa[k] || []).push(l);
  });
  return Object.keys(mapa).sort().map(function (k) {
    return { dia: k, usd: resumo(mapa[k], 'usd'), eur: resumo(mapa[k], 'eur'), n: mapa[k].length };
  });
}

function resumo(linhas, campo) {
  var v = linhas.map(function (l) { return l[campo]; });
  var soma = v.reduce(function (a, b) { return a + b; }, 0);
  return { media: soma / v.length, min: Math.min.apply(null, v), max: Math.max.apply(null, v), ultimo: v[v.length - 1] };
}

// ---------- backup do histórico (outra planilha) ----------

function abaBackup(nome) {
  var p = props();
  var id = p.getProperty('BACKUP');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.create('Monitor financeiro - backup');
  if (!id) p.setProperty('BACKUP', ss.getId());
  return ss.getSheetByName(nome) || ss.insertSheet(nome);
}

function gravar(aba, linhas) {
  aba.clearContents();
  aba.getRange(1, 1, linhas.length, linhas[0].length).setValues(linhas);
  SpreadsheetApp.flush();
}

/** Copia o histórico. Se estiver vazio, mantém a cópia anterior. */
function backup(nome) {
  var linhas = planilha().getSheetByName(ABA).getDataRange().getValues();
  if (linhas.length < 2) return null;
  gravar(abaBackup(nome), linhas);
  return linhas;
}

/** Executar no editor: faz a cópia, lê de volta e compara. */
function testarBackup() {
  var linhas = backup('semanal');
  if (!linhas) throw new Error('Histórico vazio: nada para copiar.');
  var copia = abaBackup('semanal').getDataRange().getValues();
  if (JSON.stringify(copia) !== JSON.stringify(linhas)) throw new Error('Backup diferente do histórico.');
  Logger.log('Backup OK: ' + (copia.length - 1) + ' linhas conferidas.');
}

/** Executar no editor para trazer de volta a cópia. */
function restaurar() { restaurarDe('semanal'); }
function restaurarAntesDeLimpar() { restaurarDe('antes_de_limpar'); }

function restaurarDe(nome) {
  var linhas = abaBackup(nome).getDataRange().getValues();
  if (linhas.length < 2) throw new Error('Não há cópia para restaurar.');
  gravar(planilha().getSheetByName(ABA), linhas);
  Logger.log('Restauradas ' + (linhas.length - 1) + ' linhas.');
}

// ---------- relatórios ----------

function textoRelatorio(titulo, dias, atual) {
  var todas = historico();
  var janela = porDia(todas, dias);
  if (!janela.length) return null;
  var limite = janela[0].dia;
  var linhas = todas.filter(function (l) { return formatar(l.data, 'yyyy-MM-dd') >= limite; });
  var usd = resumo(linhas, 'usd');
  var eur = resumo(linhas, 'eur');
  var u = atual ? atual.usd : usd.ultimo;
  var e = atual ? atual.eur : eur.ultimo;

  var t = [titulo + ' - ' + formatar(new Date(), 'dd/MM HH:mm'), ''];
  t.push(bloco('Dólar', u, usd));
  t.push(bloco('Euro', e, eur));
  t.push('R$ 1,00 = US$ ' + num(1 / u, 4) + ' = € ' + num(1 / e, 4));

  var dia = porDia(todas, 0);
  if (dia.length > 1) {
    var ant = dia[dia.length - 2];
    t.push('', 'Contra a média do dia anterior: dólar ' + variacao(u, ant.usd.media) +
      ', euro ' + variacao(e, ant.eur.media));
  }
  if (dias > 1) {
    t.push('', 'Média por dia (dólar | euro):');
    janela.forEach(function (d) {
      t.push(d.dia.slice(8) + '/' + d.dia.slice(5, 7) + ': ' + num(d.usd.media, 3) + ' | ' + num(d.eur.media, 3));
    });
  }
  return t.join('\n');
}

function bloco(nome, atual, r) {
  return nome + ': R$ ' + num(atual, 3) + '\n  média ' + num(r.media, 3) +
    ' · mín ' + num(r.min, 3) + ' · máx ' + num(r.max, 3);
}

function relatorio(chat, titulo, dias, atual) {
  var texto = textoRelatorio(titulo, dias, atual);
  if (!texto) return enviar(chat, 'Ainda não há histórico. Envie /agora.');
  enviar(chat, texto);
  var imagem = grafico(dias);
  if (imagem) telegram('sendPhoto', { chat_id: chat, photo: imagem });
  enviarPlanilha(chat);
}

/** 1 dia: pontos de cada coleta. Mais de 1 dia: média diária. */
function grafico(dias) {
  var todas = historico();
  var pontos;
  if (dias <= 1 || porDia(todas, dias).length < 2) {
    pontos = todas.slice(-24).map(function (l) { return [formatar(l.data, 'dd/MM HH') + 'h', l.usd, l.eur]; });
  } else {
    pontos = porDia(todas, dias).map(function (d) {
      return [d.dia.slice(8) + '/' + d.dia.slice(5, 7), d.usd.media, d.eur.media];
    });
  }
  if (pontos.length < 2) return null;
  var tabela = Charts.newDataTable()
    .addColumn(Charts.ColumnType.STRING, 'Quando')
    .addColumn(Charts.ColumnType.NUMBER, 'Dólar')
    .addColumn(Charts.ColumnType.NUMBER, 'Euro');
  pontos.forEach(function (l) { tabela.addRow(l); });
  return Charts.newLineChart()
    .setDataTable(tabela.build())
    .setTitle('Dólar e euro em reais')
    .setDimensions(1000, 500)
    .setPointStyle(Charts.PointStyle.MEDIUM)
    .build()
    .getAs('image/png')
    .setName('grafico.png');
}

function enviarAgendados() {
  var p = props();
  var dono = p.getProperty('DONO');
  if (!dono) return;
  var agora = new Date();
  if (Number(formatar(agora, 'H')) < HORA_DIARIA) return;
  var hoje = formatar(agora, 'yyyy-MM-dd');

  if (p.getProperty('DIARIO') !== hoje) {
    p.setProperty('DIARIO', hoje);
    relatorio(dono, 'Relatório do dia', 1);
  }
  if (Number(formatar(agora, 'u')) === DIA_SEMANAL && p.getProperty('SEMANAL') !== hoje) {
    p.setProperty('SEMANAL', hoje);
    relatorio(p.getProperty('GRUPO') || dono, 'Relatório semanal', 7);
    backup('semanal');
  }
}

// ---------- extras ----------

function converter(chat, valor, moeda) {
  var v = Number(String(valor).replace(',', '.'));
  var m = String(moeda || '').toLowerCase();
  if (!(v > 0) || (m !== 'usd' && m !== 'eur')) return enviar(chat, 'Use assim: /converter 100 usd (ou eur)');
  enviar(chat, num(v, 2) + ' ' + m.toUpperCase() + ' = R$ ' + num(v * cotar()[m], 2) +
    '\n(cotação comercial, sem IOF nem taxas)');
}

function alvos() {
  return JSON.parse(props().getProperty('ALVOS') || '[]');
}

function criarAlvo(chat, moeda, valor) {
  var m = String(moeda || '').toLowerCase();
  var v = Number(String(valor).replace(',', '.'));
  if (!(v > 0) || (m !== 'usd' && m !== 'eur')) return enviar(chat, 'Use assim: /alvo usd 5.20 (ou eur)');
  var lista = alvos();
  if (lista.length >= 10) return enviar(chat, 'Limite de 10 alertas. Use /alvos limpar.');
  var sobe = v > cotar()[m];
  lista.push({ m: m, v: v, sobe: sobe });
  props().setProperty('ALVOS', JSON.stringify(lista));
  enviar(chat, 'Aviso quando o ' + (m === 'usd' ? 'dólar' : 'euro') + (sobe ? ' subir' : ' cair') + ' até R$ ' + num(v, 3) + '.');
}

function listarAlvos(chat) {
  var lista = alvos();
  enviar(chat, lista.length ? lista.map(function (a) {
    return a.m.toUpperCase() + (a.sobe ? ' subir até ' : ' cair até ') + num(a.v, 3);
  }).join('\n') : 'Nenhum alerta.');
}

function verificarAlvos(c) {
  var dono = props().getProperty('DONO');
  var lista = alvos();
  if (!dono || !lista.length) return;
  var restantes = lista.filter(function (a) {
    var atingiu = a.sobe ? c[a.m] >= a.v : c[a.m] <= a.v;
    if (atingiu) enviar(dono, 'Alerta: ' + a.m.toUpperCase() + ' chegou a R$ ' + num(c[a.m], 3));
    return !atingiu;
  });
  props().setProperty('ALVOS', JSON.stringify(restantes));
}

// ---------- Excel (.xlsx montado aqui, sem pedir acesso ao Drive) ----------

function enviarPlanilha(chat) {
  var linhas = historico();
  if (!linhas.length) return enviar(chat, 'Histórico vazio.');
  var diario = [['Dia', 'Dólar médio', 'Dólar mín', 'Dólar máx', 'Euro médio', 'Euro mín', 'Euro máx', 'Coletas']]
    .concat(porDia(linhas, 0).map(function (d) {
      return [d.dia, d.usd.media, d.usd.min, d.usd.max, d.eur.media, d.eur.min, d.eur.max, d.n];
    }));
  var coletas = [['Data e hora', 'Dólar', 'Euro', 'Fonte']].concat(linhas.map(function (l) {
    return [formatar(l.data, 'dd/MM/yyyy HH:mm'), l.usd, l.eur, l.fonte];
  }));
  var arquivo = criarXlsx([['Resumo diario', diario], ['Coletas', coletas]],
    'cotacoes_' + formatar(new Date(), 'yyyy-MM-dd') + '.xlsx');
  telegram('sendDocument', { chat_id: chat, document: arquivo });
}

function criarXlsx(abas, nome) {
  var NS = 'http://schemas.openxmlformats.org/';
  var TIPO = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  var partes = [];
  function parte(caminho, xml) {
    partes.push(Utilities.newBlob('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml, 'application/xml', caminho));
  }
  parte('[Content_Types].xml', '<Types xmlns="' + NS + 'package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="' + TIPO + 'sheet.main+xml"/>' +
    abas.map(function (a, i) {
      return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="' + TIPO + 'worksheet+xml"/>';
    }).join('') + '</Types>');
  parte('_rels/.rels', '<Relationships xmlns="' + NS + 'package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' + NS + 'officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  parte('xl/workbook.xml', '<workbook xmlns="' + NS + 'spreadsheetml/2006/main" xmlns:r="' + NS + 'officeDocument/2006/relationships"><sheets>' +
    abas.map(function (a, i) {
      return '<sheet name="' + a[0] + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
    }).join('') + '</sheets></workbook>');
  parte('xl/_rels/workbook.xml.rels', '<Relationships xmlns="' + NS + 'package/2006/relationships">' +
    abas.map(function (a, i) {
      return '<Relationship Id="rId' + (i + 1) + '" Type="' + NS + 'officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
    }).join('') + '</Relationships>');
  abas.forEach(function (a, i) {
    var dados = a[1].map(function (linha) {
      return '<row>' + linha.map(function (v) {
        if (typeof v === 'number') return '<c><v>' + Math.round(v * 10000) / 10000 + '</v></c>';
        return '<c t="inlineStr"><is><t>' + String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</t></is></c>';
      }).join('') + '</row>';
    }).join('');
    parte('xl/worksheets/sheet' + (i + 1) + '.xml', '<worksheet xmlns="' + NS + 'spreadsheetml/2006/main">' +
      '<cols><col min="1" max="8" width="18" customWidth="1"/></cols><sheetData>' + dados + '</sheetData></worksheet>');
  });
  return Utilities.zip(partes, nome).setContentType(TIPO + 'sheet');
}

// ---------- utilidades ----------

function props() {
  return PropertiesService.getScriptProperties();
}

function telegram(metodo, dados) {
  var token = props().getProperty('TELEGRAM_TOKEN');
  var j;
  try {
    var r = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + metodo,
      { method: 'post', payload: dados, muteHttpExceptions: true });
    j = JSON.parse(r.getContentText());
  } catch (e) {
    // o erro de rede traz o endereço com o token: esconde antes de ir para o log
    throw new Error('Telegram ' + metodo + ': ' + esconder(e, token));
  }
  if (!j.ok) throw new Error('Telegram ' + metodo + ': ' + j.description);
  return j.result;
}

function esconder(e, token) {
  var texto = String(e && e.message || e);
  return token ? texto.split(token).join('***') : texto;
}

function enviar(chat, texto) {
  telegram('sendMessage', { chat_id: chat, text: texto });
}

function formatar(data, padrao) {
  return Utilities.formatDate(data, FUSO, padrao);
}

function num(v, casas) {
  return v.toFixed(casas).replace('.', ',');
}

function variacao(atual, base) {
  var p = (atual / base - 1) * 100;
  return (p >= 0 ? '+' : '') + num(p, 2) + '%';
}

/** No máximo um aviso de erro por dia. Nunca inclui o token. */
function avisarErro(e) {
  var p = props();
  var token = p.getProperty('TELEGRAM_TOKEN') || '';
  var texto = esconder(e, token);
  Logger.log(texto);
  var hoje = formatar(new Date(), 'yyyy-MM-dd');
  var dono = p.getProperty('DONO');
  if (dono && p.getProperty('ERRO') !== hoje) {
    p.setProperty('ERRO', hoje);
    try { enviar(dono, 'O monitor teve um erro: ' + texto.slice(0, 300)); } catch (x) {}
  }
}
