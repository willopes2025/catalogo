import { useState } from 'react';
import { Erro } from './ui';
import { exportarCsv, exportarPdf, exportarTxt, exportarXlsx, type ColunaExport } from './Exportar';

type Formato = 'xlsx' | 'csv' | 'txt' | 'pdf';

/**
 * Menu "Exportar" padrão das listas: Excel, CSV, TXT ou PDF.
 * `obter` devolve as linhas (as da tela, ou busca todas no servidor). No PDF (página deitada) dá para usar menos colunas.
 */
export function BotaoExportar<T>({ nome, titulo, colunas, colunasPdf, obter, tituloTxt, rodape }: {
  nome: string;
  titulo: string;
  colunas: ColunaExport<T>[];
  colunasPdf?: ColunaExport<T>[];
  obter: () => T[] | Promise<T[]>;
  tituloTxt?: (l: T) => string;
  rodape?: (linhas: T[]) => string;
}) {
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<unknown>(null);
  const exportar = async (f: Formato) => {
    setGerando(true);
    setErro(null);
    try {
      const linhas = await obter();
      if (!linhas.length) throw new Error('Nada para exportar com esses filtros.');
      if (f === 'xlsx') exportarXlsx(nome, colunas, linhas, titulo.slice(0, 31));
      else if (f === 'csv') exportarCsv(nome, colunas, linhas);
      else if (f === 'txt') exportarTxt(nome, colunas, linhas, tituloTxt);
      else exportarPdf(titulo, `${linhas.length} registro(s) · emitido em ${new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`, colunasPdf ?? colunas, linhas, rodape?.(linhas));
    } catch (e) {
      setErro(e);
    } finally {
      setGerando(false);
    }
  };
  return (
    <span className="flex" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
      <select value="" disabled={gerando} onChange={(e) => { const f = e.target.value as Formato; if (f) void exportar(f); }} aria-label="Exportar" style={{ maxWidth: 170, width: 'auto' }}>
        <option value="">{gerando ? 'Exportando…' : '⬇ Exportar…'}</option>
        <option value="xlsx">Excel (.xlsx)</option>
        <option value="csv">CSV</option>
        <option value="txt">TXT</option>
        <option value="pdf">PDF</option>
      </select>
      {erro != null && <Erro erro={erro} />}
    </span>
  );
}
