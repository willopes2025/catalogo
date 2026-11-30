import { useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import '../portal/portal.css';

/** APK do app da consultora (gerado pelo GitHub Actions, workflow app-representante.yml). */
export const LINK_APK_CONSULTORA = 'https://github.com/willopes2025/catalogo/releases/download/app-representante/aritana.apk';

const ua = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent);

/**
 * /app — página simples para a consultora instalar o app (link para mandar no WhatsApp).
 * O jeito mais fácil é instalar pelo navegador, com um toque, sem baixar arquivo; o APK fica como segunda opção.
 */
export function InstalarApp({ dentroDoPortal = false }: { dentroDoPortal?: boolean }) {
  const [evento, setEvento] = useState<any>(null);
  const [instalou, setInstalou] = useState(false);
  const [verApk, setVerApk] = useState(false);
  const android = /Android/i.test(ua());
  const iphone = /iPhone|iPad|iPod/i.test(ua());
  const instalado = typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches;
  useEffect(() => {
    const f = (e: Event) => { e.preventDefault(); setEvento(e); };
    window.addEventListener('beforeinstallprompt', f);
    window.addEventListener('appinstalled', () => setInstalou(true));
    return () => window.removeEventListener('beforeinstallprompt', f);
  }, []);
  const passo = (n: number, texto: React.ReactNode) => (
    <li style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginBottom: 12 }}>
      <span style={{ flex: 'none', width: 30, height: 30, borderRadius: 15, background: 'var(--marrom)', color: '#faf6ef', display: 'grid', placeItems: 'center', fontWeight: 700 }}>{n}</span>
      <span style={{ paddingTop: 4 }}>{texto}</span>
    </li>
  );
  // Fora de /portal o navegador não oferece instalar o app da consultora (o manifesto vale só ali): manda para lá.
  if (!dentroDoPortal) return <Navigate to="/portal/app" replace />;
  return (
    <div>
      <div className="p-entrar" style={{ maxWidth: 520 }}>
        <img src="/logo-marrom.png" alt="Aritana Semijoias" />
        <h1>App da consultora</h1>
        <p className="p-suave p-centro">Maleta, vendas, clientes, catálogo e comissão no seu celular.</p>

        {instalado || instalou ? (
          <div className="p-aviso ok">Pronto! O app da Aritana já está no seu celular. Abra pelo ícone na tela.</div>
        ) : iphone ? (
          <div className="p-cartao">
            <b>No iPhone</b>
            <ol style={{ listStyle: 'none', padding: 0, margin: '12px 0 0' }}>
              {passo(1, <>Abra este link no <b>Safari</b> (o navegador da bússola).</>)}
              {passo(2, <>Toque em <b>Compartilhar</b>: o quadrado com a setinha para cima, embaixo da tela.</>)}
              {passo(3, <>Desça e toque em <b>Adicionar à Tela de Início</b>, depois em <b>Adicionar</b>.</>)}
              {passo(4, <>Pronto: abra pelo ícone da <b>Aritana</b> e entre com seu CPF.</>)}
            </ol>
          </div>
        ) : (
          <>
            <div className="p-cartao p-col">
              <b>Jeito mais fácil: um toque</b>
              <span className="p-suave">Não precisa baixar arquivo nem mudar configuração.</span>
              {evento ? (
                <button className="p-botao" style={{ fontSize: 18, padding: 16 }} onClick={() => { evento.prompt(); setEvento(null); }}>Instalar o app da Aritana</button>
              ) : (
                <ol style={{ listStyle: 'none', padding: 0, margin: '8px 0 0' }}>
                  {passo(1, <>Abra este link no <b>Chrome</b>.</>)}
                  {passo(2, <>Toque nos <b>três pontinhos ⋮</b> no alto da tela.</>)}
                  {passo(3, <>Toque em <b>Instalar app</b> (ou <b>Adicionar à tela inicial</b>).</>)}
                  {passo(4, <>Abra pelo ícone da <b>Aritana</b> e entre com seu CPF.</>)}
                </ol>
              )}
            </div>
            {android && (
              <div className="p-cartao p-col">
                <b>Ou baixe o aplicativo (Android)</b>
                {!verApk ? (
                  <button className="p-link" onClick={() => setVerApk(true)}>Ver como baixar o arquivo</button>
                ) : (
                  <>
                    <ol style={{ listStyle: 'none', padding: 0, margin: '8px 0 0' }}>
                      {passo(1, <>Toque em <b>Baixar o app</b> aqui embaixo e espere terminar.</>)}
                      {passo(2, <>Toque no aviso <b>aritana.apk</b> (ou abra em <b>Downloads</b>).</>)}
                      {passo(3, <>Se aparecer "instalação bloqueada", toque em <b>Configurações</b> e ligue <b>Permitir desta fonte</b>. Volte.</>)}
                      {passo(4, <>Toque em <b>Instalar</b> e depois em <b>Abrir</b>.</>)}
                    </ol>
                    <a className="p-botao claro" href={LINK_APK_CONSULTORA}>Baixar o app</a>
                  </>
                )}
              </div>
            )}
          </>
        )}
        <Link to="/portal/entrar" className="p-link p-centro">Entrar sem instalar</Link>
        <p className="p-suave p-centro" style={{ fontSize: 12 }}>Dúvida? Fale com a equipe da Aritana pelo WhatsApp.</p>
      </div>
    </div>
  );
}
