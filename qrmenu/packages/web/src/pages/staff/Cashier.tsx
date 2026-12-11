/** Cashier screen (bills, discounts, payments, receipt printing) arrives in Phase 2. */
import { Link } from 'react-router';
import { useI18n } from '../../lib/i18n';
import { StaffShell } from '../../components/StaffShell';
import { Card, Icon } from '../../components/ui';

export function CashierPlaceholder() {
  const { t } = useI18n();
  return (
    <StaffShell title={t('cashier.title')}>
      <div className="mx-auto max-w-lg p-6">
        <Card className="p-6 text-center">
          <Icon name="receipt" className="mx-auto h-10 w-10 text-brand-600" />
          <h2 className="mt-3 text-xl font-semibold">{t('cashier.soon')}</h2>
          <p className="mt-2 text-stone-600">{t('cashier.soonText')}</p>
          <Link to="/waiter" className="mt-5 inline-block rounded-xl bg-brand-600 px-5 py-2.5 font-medium text-white">
            {t('waiter.tables')}
          </Link>
        </Card>
      </div>
    </StaffShell>
  );
}
