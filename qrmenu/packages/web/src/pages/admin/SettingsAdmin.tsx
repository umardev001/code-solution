/** Restaurant settings: name, logo, tax & service charge, rounding, order approval, languages, WiFi. */
import { useState } from 'react';
import { bpToPercentString, calculateBill, formatMoney, percentStringToBp, type Settings } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { errorText, useI18n } from '../../lib/i18n';
import { useToast } from '../../lib/hooks';
import { Button, Card, Field, Icon, Input, Select, Spinner, Toast, Toggle } from '../../components/ui';
import { Loading, PageTitle, useLoad, useToken } from './common';

type Form = Omit<Settings, 'updated_at' | 'logo_url'>;

function PercentInput({ bp, onChange }: { bp: number; onChange: (bp: number) => void }) {
  const [text, setText] = useState(bpToPercentString(bp));
  return (
    <div className="relative">
      <Input
        inputMode="decimal"
        className="font-num pe-8"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            const v = percentStringToBp(e.target.value || '0');
            if (v >= 0 && v <= 10000) onChange(v);
          } catch {
            /* keep typing */
          }
        }}
      />
      <span className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-stone-500">%</span>
    </div>
  );
}

export function SettingsAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const { toast, show } = useToast();
  const res = useLoad(() => api.get<{ settings: Settings }>('/admin/settings', { token }).then((r) => r.settings), [token]);
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);

  if (!res.data) return <Loading error={res.error} retry={res.reload} />;
  const s = res.data;
  const f: Form = form ?? (({ updated_at: _u, logo_url: _l, ...rest }) => rest)(s);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...f, [k]: v });

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put<{ settings: Settings }>('/admin/settings', f, { token });
      res.setData(r.settings);
      setForm(null);
      show(t('admin.saved'));
    } catch (e) {
      show(errorText(t, e), 'error');
    } finally {
      setBusy(false);
    }
  };

  // live example so the owner can see what the tax settings do
  const example = calculateBill({
    subtotal: 100000,
    settings: { tax_rate_bp: f.tax_rate_bp, tax_inclusive: f.tax_inclusive, tax_on_service_charge: f.tax_on_service_charge, service_charge_bp: f.service_charge_bp, rounding: f.rounding },
    order_type: 'dine_in',
  });

  return (
    <div>
      <Toast toast={toast} />
      <PageTitle
        actions={
          <Button onClick={save} disabled={busy || !form}>
            {busy && <Spinner />} {t('common.save')}
          </Button>
        }
      >
        {t('admin.settings')}
      </PageTitle>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="grid content-start gap-3 p-4">
          <h3 className="font-semibold">{t('admin.restaurant')}</h3>
          <div className="flex items-center gap-4">
            {s.logo_url ? <img src={s.logo_url} alt="" className="h-16 w-16 rounded-xl object-contain ring-1 ring-stone-200" /> : <div className="h-16 w-16 rounded-xl bg-stone-100" />}
            <label className="flex cursor-pointer items-center gap-2 rounded-xl bg-stone-900 px-3 py-2 text-sm font-medium text-white">
              {logoBusy ? <Spinner /> : <Icon name="image" />} {t('admin.uploadLogo')}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setLogoBusy(true);
                  try {
                    await api.post('/admin/settings/logo', undefined, { token, raw: file });
                    await res.reload();
                    show(t('admin.saved'));
                  } catch (err) {
                    show(errorText(t, err), 'error');
                  } finally {
                    setLogoBusy(false);
                  }
                }}
              />
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.nameEn')}>
              <Input value={f.restaurant_name} onChange={(e) => set('restaurant_name', e.target.value)} />
            </Field>
            <Field label={t('admin.nameUr')}>
              <Input dir="rtl" className="font-urdu" value={f.restaurant_name_ur} onChange={(e) => set('restaurant_name_ur', e.target.value)} />
            </Field>
            <Field label={t('admin.address')}>
              <Input value={f.address} onChange={(e) => set('address', e.target.value)} />
            </Field>
            <Field label={t('admin.phone')}>
              <Input value={f.phone} onChange={(e) => set('phone', e.target.value)} />
            </Field>
            <Field label="NTN">
              <Input value={f.ntn} onChange={(e) => set('ntn', e.target.value)} />
            </Field>
            <Field label={t('admin.currency')}>
              <Input value={f.currency} onChange={(e) => set('currency', e.target.value)} />
            </Field>
          </div>
          <Field label={t('admin.billFooter')}>
            <Input value={f.bill_footer} onChange={(e) => set('bill_footer', e.target.value)} />
          </Field>
          <Field label={t('admin.slipLang')}>
            <Select value={f.slip_lang} onChange={(e) => set('slip_lang', e.target.value as Form['slip_lang'])}>
              <option value="both">{t('slip.both')}</option>
              <option value="en">{t('slip.en')}</option>
              <option value="ur">{t('slip.ur')}</option>
            </Select>
          </Field>
        </Card>

        <Card className="grid content-start gap-3 p-4">
          <h3 className="font-semibold">{t('admin.taxTitle')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.taxRate')}>
              <PercentInput bp={f.tax_rate_bp} onChange={(v) => set('tax_rate_bp', v)} />
            </Field>
            <Field label={t('admin.serviceCharge')} hint={t('admin.serviceChargeHint')}>
              <PercentInput bp={f.service_charge_bp} onChange={(v) => set('service_charge_bp', v)} />
            </Field>
            <Field label={t('admin.rounding')}>
              <Select value={f.rounding} onChange={(e) => set('rounding', Number(e.target.value) as Form['rounding'])}>
                <option value={0}>{t('admin.noRounding')}</option>
                <option value={100}>Rs 1</option>
                <option value={500}>Rs 5</option>
                <option value={1000}>Rs 10</option>
              </Select>
            </Field>
          </div>
          <Toggle checked={f.tax_inclusive} onChange={(v) => set('tax_inclusive', v)} label={t('admin.taxInclusive')} />
          <Toggle checked={f.tax_on_service_charge} onChange={(v) => set('tax_on_service_charge', v)} label={t('admin.taxOnSc')} />
          <div className="font-num rounded-xl bg-stone-50 p-3 text-sm ring-1 ring-stone-200" dir="ltr">
            <div className="mb-1 font-sans font-semibold">{t('admin.example')}: Rs 1,000</div>
            {example.service_charge > 0 && <div>Service charge: {formatMoney(example.service_charge, f.currency)}</div>}
            <div>
              Tax: {formatMoney(example.tax, f.currency)} {example.tax_included ? '(included)' : ''}
            </div>
            {example.rounding !== 0 && <div>Rounding: {formatMoney(example.rounding, f.currency)}</div>}
            <div className="font-semibold">Total: {formatMoney(example.total, f.currency)}</div>
          </div>
        </Card>

        <Card className="grid content-start gap-3 p-4">
          <h3 className="font-semibold">{t('admin.ordering')}</h3>
          <Field label={t('admin.approval')}>
            <Select value={f.order_approval} onChange={(e) => set('order_approval', e.target.value as Form['order_approval'])}>
              <option value="off">{t('admin.approvalOff')}</option>
              <option value="first">{t('admin.approvalFirst')}</option>
              <option value="all">{t('admin.approvalAll')}</option>
            </Select>
          </Field>
          <Field label={t('admin.languages')}>
            <div className="flex gap-4">
              {(['en', 'ur'] as const).map((l) => (
                <label key={l} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-brand-600"
                    checked={f.languages.includes(l)}
                    onChange={(e) => {
                      const next = e.target.checked ? [...new Set([...f.languages, l])] : f.languages.filter((x) => x !== l);
                      if (next.length) setForm({ ...f, languages: next, default_lang: next.includes(f.default_lang) ? f.default_lang : next[0] });
                    }}
                  />
                  {l === 'en' ? 'English' : 'اردو'}
                </label>
              ))}
            </div>
          </Field>
          <Field label={t('admin.defaultLang')}>
            <Select value={f.default_lang} onChange={(e) => set('default_lang', e.target.value as Form['default_lang'])}>
              {f.languages.map((l) => (
                <option key={l} value={l}>
                  {l === 'en' ? 'English' : 'اردو'}
                </option>
              ))}
            </Select>
          </Field>
          <Toggle checked={f.show_unavailable_items} onChange={(v) => set('show_unavailable_items', v)} label={t('admin.showUnavailable')} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.cashierDiscount')}>
              <PercentInput bp={f.discount_limits.cashier_bp} onChange={(v) => set('discount_limits', { ...f.discount_limits, cashier_bp: v })} />
            </Field>
            <Field label={t('admin.managerDiscount')}>
              <PercentInput bp={f.discount_limits.manager_bp} onChange={(v) => set('discount_limits', { ...f.discount_limits, manager_bp: v })} />
            </Field>
          </div>
        </Card>

        <Card className="grid content-start gap-3 p-4">
          <h3 className="font-semibold">{t('admin.network')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('admin.wifiName')}>
              <Input value={f.wifi_ssid} onChange={(e) => set('wifi_ssid', e.target.value)} />
            </Field>
            <Field label={t('admin.wifiPassword')}>
              <Input value={f.wifi_password} onChange={(e) => set('wifi_password', e.target.value)} />
            </Field>
            <Field label={t('admin.wifiType')}>
              <Select value={f.wifi_type} onChange={(e) => set('wifi_type', e.target.value as Form['wifi_type'])}>
                <option value="WPA">WPA / WPA2</option>
                <option value="WEP">WEP</option>
                <option value="nopass">{t('admin.noPassword')}</option>
              </Select>
            </Field>
            <Field label={t('admin.serverUrl')} hint={t('admin.serverUrlHint')}>
              <Input dir="ltr" className="font-num" placeholder="http://192.168.1.10" value={f.server_url} onChange={(e) => set('server_url', e.target.value.trim())} />
            </Field>
          </div>
        </Card>
      </div>
    </div>
  );
}
