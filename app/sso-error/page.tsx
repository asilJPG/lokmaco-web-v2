import type { Metadata } from 'next';
import type { SsoFailure } from '@/lib/hub-sso';
import { readSsoConfig } from '@/lib/hub-sso';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Вход из Lokma Hub', referrer: 'no-referrer' };

const TEXT: Record<SsoFailure, string> = {
  bad_request: 'Ссылка для входа неполная или повреждена.',
  not_configured: 'Вход из хаба на этом сайте ещё не настроен.',
  hub_rejected: 'Ссылка для входа устарела или уже использована.',
  hub_unavailable: 'Хаб сейчас не отвечает.',
  bad_response: 'Хаб ответил не так, как ожидалось.',
  user_unavailable: 'Учётная запись на этом сайте недоступна.',
  second_factor: 'Для этой учётной записи нужен вход по Face ID / Touch ID.',
};

/**
 * Страница отказа входа из хаба. Сама никуда не уводит (без автоповторов и
 * циклов) — только ссылки: вернуться в хаб и повторить или войти паролем.
 */
export default function SsoErrorPage({ searchParams }: { searchParams: { reason?: string } }) {
  const reason = (searchParams.reason && searchParams.reason in TEXT ? searchParams.reason : 'bad_request') as SsoFailure;
  const hub = readSsoConfig(process.env)?.hubUrl;
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24 }}>
      <div className="card" style={{ maxWidth: 420, width: '100%', padding: 24, textAlign: 'center' }}>
        <h1 style={{ fontSize: 20, marginBottom: 8 }}>Не удалось войти</h1>
        <p style={{ color: 'var(--text-muted)', marginBottom: 20 }}>{TEXT[reason]}</p>
        <div style={{ display: 'grid', gap: 10 }}>
          {hub && <a className="btn btn--primary" href={hub} rel="noreferrer">Вернуться в хаб и повторить</a>}
          <a className="btn btn--soft" href="/login">Войти по паролю</a>
        </div>
      </div>
    </main>
  );
}
