import { strToU8, zipSync } from 'fflate';

/** Coluna de exportação: texto, número (vira número na planilha), dinheiro em centavos ou data AAAA-MM-DD. */
export interface ColunaExport<T> {
  titulo: string;
  tipo?: 'texto' | 'numero' | 'centavos' | 'data';
  valor: (l: T) => string | number | null | undefined;
}

const nomeArquivo = (nome: string, ext: string) => `${nome.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9-]+/g, '-').replace(/-+/g, '-').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.${ext}`;

function baixar(conteudo: BlobPart, tipo: string, arquivo: string) {
  const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
  const a = document.createElement('a');
  a.href = url;
  a.download = arquivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const dataBR = (v: string) => (/^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10).split('-').reverse().join('/') : v);

/** CSV no padrão do Excel brasileiro: ponto e vírgula, vírgula decimal e acentos certos (BOM). */
export function exportarCsv<T>(nome: string, colunas: ColunaExport<T>[], linhas: T[]) {
  const cel = (v: string) => (/[;"\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const fmt = (c: ColunaExport<T>, l: T) => {
    const v = c.valor(l);
    if (v == null || v === '') return '';
    if (c.tipo === 'centavos') return (Number(v) / 100).toFixed(2).replace('.', ',');
    if (c.tipo === 'numero') return String(v).replace('.', ',');
    if (c.tipo === 'data') return dataBR(String(v));
    return String(v);
  };
  const txt = [colunas.map((c) => cel(c.titulo)).join(';'), ...linhas.map((l) => colunas.map((c) => cel(fmt(c, l))).join(';'))].join('\r\n');
  baixar('﻿' + txt, 'text/csv;charset=utf-8', nomeArquivo(nome, 'csv'));
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const letra = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Planilha .xlsx de verdade (números, datas e dinheiro como números, cabeçalho em negrito e fixo). */
export function exportarXlsx<T>(nome: string, colunas: ColunaExport<T>[], linhas: T[], abaNome = 'Planilha') {
  // Estilos: 0 normal, 1 cabeçalho negrito, 2 dinheiro (#,##0.00), 3 data (dd/mm/aaaa)
  const estilos = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const linhaXml = (r: number, cels: string[]) => `<row r="${r}">${cels.join('')}</row>`;
  const cab = linhaXml(1, colunas.map((c, i) => `<c r="${letra(i)}1" t="inlineStr" s="1"><is><t>${esc(c.titulo)}</t></is></c>`));
  const corpo = linhas.map((l, li) => {
    const r = li + 2;
    return linhaXml(r, colunas.map((c, i) => {
      const ref = `${letra(i)}${r}`;
      const v = c.valor(l);
      if (v == null || v === '') return `<c r="${ref}"/>`;
      if (c.tipo === 'centavos') return `<c r="${ref}" s="2"><v>${Number(v) / 100}</v></c>`;
      if (c.tipo === 'numero' && !Number.isNaN(Number(v))) return `<c r="${ref}"><v>${Number(v)}</v></c>`;
      if (c.tipo === 'data' && /^\d{4}-\d{2}-\d{2}/.test(String(v))) {
        const [y, m, d] = String(v).slice(0, 10).split('-').map(Number);
        return `<c r="${ref}" s="3"><v>${(Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
    }));
  });
  const larguras = colunas.map((c, i) => {
    const maior = Math.max(c.titulo.length, ...linhas.slice(0, 300).map((l) => String(c.valor(l) ?? '').length));
    return `<col min="${i + 1}" max="${i + 1}" width="${Math.min(60, Math.max(10, maior + 2))}" customWidth="1"/>`;
  });
  const planilha = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${larguras.join('')}</cols><sheetData>${cab}${corpo.join('')}</sheetData><autoFilter ref="A1:${letra(colunas.length - 1)}${linhas.length + 1}"/></worksheet>`;
  const aba = esc(abaNome.slice(0, 31).replace(/[\\/?*[\]:]/g, ' '));
  const arquivos = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${aba}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${aba}'!$A$1:$${letra(colunas.length - 1)}$${linhas.length + 1}</definedName></definedNames></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(estilos),
    'xl/worksheets/sheet1.xml': strToU8(planilha),
  };
  baixar(zipSync(arquivos, { level: 6 }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', nomeArquivo(nome, 'xlsx'));
}

/** PDF: abre uma página de impressão com a tabela; no diálogo, escolha "Salvar como PDF". */
export function exportarPdf<T>(titulo: string, subtitulo: string, colunas: ColunaExport<T>[], linhas: T[], rodape?: string) {
  const fmt = (c: ColunaExport<T>, l: T) => {
    const v = c.valor(l);
    if (v == null || v === '') return '';
    if (c.tipo === 'centavos') return (Number(v) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    if (c.tipo === 'data') return dataBR(String(v));
    return String(v);
  };
  const num = (c: ColunaExport<T>) => c.tipo === 'centavos' || c.tipo === 'numero';
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(titulo)}</title>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  body { font-family: Arial, Helvetica, sans-serif; color: #2b211b; font-size: 10.5px; }
  h1 { font-size: 17px; margin: 0 0 2px; } .sub { color: #7a6a5c; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #5c4a3d; color: #fff; text-align: left; padding: 5px 6px; font-size: 10px; }
  td { border-bottom: 1px solid #e6dccf; padding: 4px 6px; vertical-align: top; }
  tr:nth-child(even) td { background: #faf6f0; }
  .n { text-align: right; white-space: nowrap; } tfoot td { font-weight: bold; border-top: 2px solid #5c4a3d; background: #fff !important; }
  thead { display: table-header-group; } tr { page-break-inside: avoid; }
</style></head><body>
<h1>${esc(titulo)}</h1><div class="sub">${esc(subtitulo)}</div>
<table><thead><tr>${colunas.map((c) => `<th class="${num(c) ? 'n' : ''}">${esc(c.titulo)}</th>`).join('')}</tr></thead>
<tbody>${linhas.map((l) => `<tr>${colunas.map((c) => `<td class="${num(c) ? 'n' : ''}">${esc(fmt(c, l))}</td>`).join('')}</tr>`).join('')}</tbody>
${rodape ? `<tfoot><tr><td colspan="${colunas.length}">${esc(rodape)}</td></tr></tfoot>` : ''}
</table><script>window.onload = () => { window.print(); };</script></body></html>`;
  const w = window.open('', '_blank');
  if (!w) {
    // Navegador bloqueou a janela: baixa o HTML para abrir e imprimir.
    baixar(html, 'text/html;charset=utf-8', nomeArquivo(titulo, 'html'));
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
}

/** PDF de um pedaço da tela (ex.: resultado da Assertiva): abre a impressão com o mesmo visual, para "Salvar como PDF". */
export function exportarElementoPdf(titulo: string, subtitulo: string, el: HTMLElement) {
  const estilos = [...document.querySelectorAll('style, link[rel="stylesheet"]')].map((n) => (n instanceof HTMLLinkElement ? `<link rel="stylesheet" href="${n.href}">` : n.outerHTML)).join('\n');
  const conteudo = el.cloneNode(true) as HTMLElement;
  conteudo.querySelectorAll('button, .nao-imprimir').forEach((b) => b.remove());
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(titulo)}</title>${estilos}
<style>
  @page { size: A4; margin: 12mm; }
  body { background: #fff !important; padding: 0 !important; font-size: 12px; }
  .cartao { break-inside: avoid; box-shadow: none !important; }
  .grade.g2 { grid-template-columns: 1fr 1fr !important; } .grade.g4 { grid-template-columns: repeat(4, 1fr) !important; }
  .cab-pdf h1 { font-size: 18px; margin: 0 0 2px; } .cab-pdf .sub { color: #7a6a5c; margin-bottom: 12px; }
</style></head><body>
<div class="cab-pdf"><h1>${esc(titulo)}</h1><div class="sub">${esc(subtitulo)}</div></div>
${conteudo.outerHTML}
<script>window.onload = () => { setTimeout(() => window.print(), 300); };</script></body></html>`;
  const w = window.open('', '_blank');
  if (!w) { baixar(html, 'text/html;charset=utf-8', nomeArquivo(titulo, 'html')); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
}

/** TXT: uma ficha por linha da tabela ("Campo: valor"), separadas por uma linha em branco. Abre em qualquer celular. */
export function exportarTxt<T>(nome: string, colunas: ColunaExport<T>[], linhas: T[], titulo?: (l: T) => string) {
  const fmt = (c: ColunaExport<T>, l: T) => {
    const v = c.valor(l);
    if (v == null || v === '') return '';
    if (c.tipo === 'centavos') return (Number(v) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    if (c.tipo === 'data') return dataBR(String(v));
    return String(v);
  };
  const blocos = linhas.map((l, i) => {
    const cab = titulo ? `${i + 1}. ${titulo(l)}` : `${i + 1}.`;
    const campos = colunas.map((c) => [c.titulo, fmt(c, l)] as const).filter(([, v]) => v).map(([t, v]) => `${t}: ${v}`);
    return [cab, '-'.repeat(Math.min(60, cab.length)), ...campos].join('\r\n');
  });
  baixar('﻿' + blocos.join('\r\n\r\n') + '\r\n', 'text/plain;charset=utf-8', nomeArquivo(nome, 'txt'));
}
