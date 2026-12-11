/** Start page on the counter PC: go to the right screen, or log in. */
import { Link, Navigate } from 'react-router';
import { homeRouteOf } from '@qrmenu/shared';
import { useAuth } from '../../lib/auth';
import { useI18n } from '../../lib/i18n';
import { Icon, LangButton } from '../../components/ui';
import { useSetupRedirect } from '../../lib/setup';

export function Home() {
  const { session } = useAuth();
  const { t } = useI18n();
  useSetupRedirect();
  if (session) return <Navigate to={homeRouteOf(session.user.role)} replace />;
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 bg-gradient-to-br from-stone-900 via-stone-800 to-brand-900 p-6 text-center text-white">
      <div className="absolute end-4 top-4">
        <LangButton className="text-stone-800" />
      </div>
      <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-600">
        <Icon name="qr" className="h-9 w-9" />
      </span>
      <div>
        <h1 className="text-3xl font-semibold">IronicXsoft QR Menu</h1>
        <p className="mt-2 max-w-md text-white/70">{t('home.subtitle')}</p>
      </div>
      <Link to="/login" className="rounded-2xl bg-brand-600 px-8 py-3.5 text-lg font-semibold shadow-lg hover:bg-brand-700">
        {t('login.title')}
      </Link>
      <p className="max-w-sm text-sm text-white/50">{t('qr.missing')}</p>
    </div>
  );
}
