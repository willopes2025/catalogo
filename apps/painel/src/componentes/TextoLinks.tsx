import { Fragment } from 'react';

// Endereços com http(s)://, com www. ou domínio conhecido (ex.: aritana.com.br, site.com/x). E-mail não vira link de site.
const LINK = /\b((?:https?:\/\/|www\.)[^\s<>"']+|(?<![@\w.-])[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|br|io|app|link|me|co|info|site|store|shop|online|dev)(?:\.[a-z]{2})?(?:\/[^\s<>"']*)?)/gi;

/** Tira do fim do link a pontuação que é da frase ("veja www.site.com." → sem o ponto; parêntese só se não abriu dentro). */
function aparar(url: string): [string, string] {
  let fim = '';
  while (/[.,;:!?)\]}'"»]$/.test(url)) {
    const c = url.slice(-1);
    if (c === ')' && (url.match(/\(/g)?.length ?? 0) >= (url.match(/\)/g)?.length ?? 0)) break;
    fim = c + fim;
    url = url.slice(0, -1);
  }
  return [url, fim];
}

/** Texto de mensagem com os endereços de site clicáveis (abrem em outra aba). Mantém quebras de linha de quem usa pre-wrap. */
export function TextoLinks({ texto }: { texto: string | null | undefined }) {
  if (!texto) return null;
  const partes: React.ReactNode[] = [];
  let ultimo = 0;
  for (const m of texto.matchAll(LINK)) {
    const [url, sobra] = aparar(m[0]);
    if (!url) continue;
    const ini = m.index ?? 0;
    if (ini > ultimo) partes.push(texto.slice(ultimo, ini));
    const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    partes.push(
      <a key={ini} href={href} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline', wordBreak: 'break-all' }} onClick={(e) => e.stopPropagation()}>
        {url}
      </a>,
    );
    if (sobra) partes.push(sobra);
    ultimo = ini + m[0].length;
  }
  if (ultimo < texto.length) partes.push(texto.slice(ultimo));
  return <>{partes.map((p, i) => <Fragment key={i}>{p}</Fragment>)}</>;
}
