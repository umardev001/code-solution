/**
 * First-start setup wizard (spec Section 9, step 4): restaurant, tables, Owner PIN, WiFi,
 * printers, then print the QR cards. Runs only on the server PC (the server checks it too).
 */
import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { printerAddressProblem, type Lang, type SetupBody, type SetupStatus } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { Button, Card, Field, Icon, Input, LangButton, Select, Spinner, Stepper, Toggle } from '../../components/ui';

type PrinterDraft = NonNullable<SetupBody['printers']>[number];
const STEPS = ['setup.restaurant', 'setup.tables', 'setup.owner', 'setup.wifi', 'setup.printers', 'setup.review'] as const;

export function SetupWizard() {
  const { t, lang } = useI18n();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [step, setStep] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [form, setForm] = useState({
    restaurant_name: '',
    restaurant_name_ur: '',
    address: '',
    phone: '',
    tables: 10,
    owner_name: 'Owner',
    owner_pin: '',
    pin2: '',
    wifi_ssid: '',
    wifi_password: '',
    wifi_type: 'WPA' as 'WPA' | 'WEP' | 'nopass',
    sample_menu: true,
  });
  const [printers, setPrinters] = useState<PrinterDraft[]>([]);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    api.get<SetupStatus>('/setup').then(setStatus, (e) => setError(errorText(t, e)));
  }, [t]);

  if (!status) return <div className="p-10 text-center text-stone-500">{error || <Spinner />}</div>;
  if (!status.needed && step < STEPS.length) return <Navigate to="/login" replace />;
  if (!status.allowed) {
    return (
      <Shell>
        <Card className="p-6 text-center">
          <Icon name="server" className="mx-auto mb-3 h-10 w-10 text-brand-600" />
          <h1 className="text-xl font-semibold">{t('setup.notHere')}</h1>
          <p className="mt-2 text-stone-600">{t('setup.notHereText')}</p>
        </Card>
      </Shell>
    );
  }

  const pinProblem = !/^\d{4,6}$/.test(form.owner_pin) ? t('setup.pin') : form.owner_pin === '1234' ? t('setup.pinDefault') : form.owner_pin !== form.pin2 ? t('setup.pinMismatch') : '';
  const printerProblem = printers.map((p) => (p.name.trim() ? printerAddressProblem(p.connection, p.address) : t('admin.name')));
  const canNext = [
    form.restaurant_name.trim().length > 0,
    form.tables >= 1 && form.tables <= 200,
    !pinProblem,
    true,
    printerProblem.every((p) => !p),
    true,
  ][step];

  const finish = async () => {
    setBusy(true);
    setError('');
    try {
      const body: SetupBody = {
        restaurant_name: form.restaurant_name.trim(),
        restaurant_name_ur: form.restaurant_name_ur.trim(),
        address: form.address.trim(),
        phone: form.phone.trim(),
        tables: form.tables,
        owner_name: form.owner_name.trim() || 'Owner',
        owner_pin: form.owner_pin,
        wifi_ssid: form.wifi_ssid.trim(),
        wifi_password: form.wifi_password,
        wifi_type: form.wifi_type,
        default_lang: lang as Lang,
        printers: printers.map((p) => ({ ...p, name: p.name.trim(), address: p.address.trim() })),
        sample_menu: form.sample_menu,
      };
      const r = await api.post<Parameters<typeof login>[0] & { tables_created: number }>('/setup', body);
      login(r);
      try {
        const info = await api.get<{ server_url: string }>('/system/info', { token: r.token });
        setServerUrl(info.server_url);
      } catch {
        /* shown without the address */
      }
      setStep(STEPS.length);
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  // ---------- screens ----------
  if (step === -1) {
    return (
      <Shell>
        <Card className="p-8 text-center">
          <span className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-600 text-white">
            <Icon name="qr" className="h-9 w-9" />
          </span>
          <h1 className="text-2xl font-semibold">{t('setup.welcome')}</h1>
          <p className="mx-auto mt-3 max-w-md text-stone-600">{t('setup.welcomeText')}</p>
          <Button size="lg" className="mt-6" onClick={() => setStep(0)}>
            {t('setup.start')}
          </Button>
        </Card>
      </Shell>
    );
  }

  if (step === STEPS.length) {
    return (
      <Shell>
        <Card className="p-8 text-center">
          <span className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
            <Icon name="check" className="h-9 w-9" />
          </span>
          <h1 className="text-2xl font-semibold">{t('setup.done')}</h1>
          <p className="mx-auto mt-2 max-w-md text-stone-600">{t('setup.doneText')}</p>
          {serverUrl && (
            <div className="mx-auto mt-5 max-w-md rounded-2xl bg-stone-50 p-4">
              <div className="text-sm text-stone-500">{t('setup.phonesOpen')}</div>
              <div className="font-num mt-1 text-2xl font-semibold text-brand-700" dir="ltr">
                {serverUrl}
              </div>
            </div>
          )}
          <p className="mx-auto mt-4 max-w-md text-sm text-amber-800">{t('setup.fixedIp')}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button size="lg" onClick={() => navigate('/admin/tables?print=1')}>
              <Icon name="print" /> {t('setup.printCards')}
            </Button>
            <Link to="/admin" className="rounded-xl border border-stone-300 px-5 py-3 font-medium hover:bg-stone-50">
              {t('setup.openAdmin')}
            </Link>
          </div>
        </Card>
      </Shell>
    );
  }

  return (
    <Shell>
      <Card className="p-6">
        <div className="mb-1 text-sm text-stone-500">{t('setup.step', { n: step + 1, total: STEPS.length })}</div>
        <div className="mb-4 flex gap-1">
          {STEPS.map((s, i) => (
            <span key={s} className={`h-1.5 flex-1 rounded-full ${i <= step ? 'bg-brand-600' : 'bg-stone-200'}`} />
          ))}
        </div>
        <h1 className="mb-4 text-xl font-semibold">{t(STEPS[step] as TKey)}</h1>

        {step === 0 && (
          <div className="grid gap-1">
            <Field label={t('setup.restaurantName')}>
              <Input autoFocus value={form.restaurant_name} onChange={(e) => set('restaurant_name', e.target.value)} placeholder="City Cafe & Grill" maxLength={80} />
            </Field>
            <Field label={t('setup.restaurantNameUr')}>
              <Input dir="rtl" className="font-urdu" value={form.restaurant_name_ur} onChange={(e) => set('restaurant_name_ur', e.target.value)} maxLength={80} />
            </Field>
            <Field label={t('setup.address')}>
              <Input value={form.address} onChange={(e) => set('address', e.target.value)} maxLength={200} />
            </Field>
            <Field label={t('setup.phone')}>
              <Input dir="ltr" inputMode="tel" value={form.phone} onChange={(e) => set('phone', e.target.value)} maxLength={40} />
            </Field>
          </div>
        )}

        {step === 1 && (
          <div>
            <p className="mb-4 text-stone-600">{t('setup.tablesText')}</p>
            <Field label={t('setup.tablesCount')}>
              <div className="flex items-center gap-4">
                <Stepper value={form.tables} onChange={(v) => set('tables', v)} min={1} max={200} />
                <Input dir="ltr" type="number" min={1} max={200} className="w-28" value={form.tables} onChange={(e) => set('tables', Math.max(1, Math.min(200, Number(e.target.value) || 1)))} />
              </div>
            </Field>
            <div className="mt-4 rounded-2xl border border-stone-200 p-4">
              <Toggle checked={form.sample_menu} onChange={(v) => set('sample_menu', v)} label={<span className="font-medium">{t('setup.sampleMenu')}</span>} />
              <p className="mt-2 text-sm text-stone-600">{t('setup.sampleMenuHint')}</p>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="grid gap-1">
            <p className="mb-3 text-stone-600">{t('setup.ownerText')}</p>
            <Field label={t('setup.ownerName')}>
              <Input value={form.owner_name} onChange={(e) => set('owner_name', e.target.value)} maxLength={80} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('setup.pin')}>
                <Input dir="ltr" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={form.owner_pin} onChange={(e) => set('owner_pin', e.target.value.replace(/\D/g, ''))} />
              </Field>
              <Field label={t('setup.pinAgain')}>
                <Input dir="ltr" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} value={form.pin2} onChange={(e) => set('pin2', e.target.value.replace(/\D/g, ''))} />
              </Field>
            </div>
            {form.owner_pin.length >= 4 && pinProblem && <p className="text-sm text-red-700">{pinProblem}</p>}
          </div>
        )}

        {step === 3 && (
          <div className="grid gap-1">
            <p className="mb-3 text-stone-600">{t('setup.wifiText')}</p>
            <Field label={t('admin.wifiName')}>
              <Input dir="ltr" value={form.wifi_ssid} onChange={(e) => set('wifi_ssid', e.target.value)} placeholder="CityCafe-Guest" maxLength={32} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
              <Field label={t('admin.wifiPassword')}>
                <Input dir="ltr" value={form.wifi_password} onChange={(e) => set('wifi_password', e.target.value)} maxLength={63} />
              </Field>
              <Field label={t('admin.wifiType')}>
                <Select value={form.wifi_type} onChange={(e) => set('wifi_type', e.target.value as typeof form.wifi_type)}>
                  <option value="WPA">WPA/WPA2</option>
                  <option value="WEP">WEP</option>
                  <option value="nopass">—</option>
                </Select>
              </Field>
            </div>
            <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{t('setup.wifiIsolation')}</p>
          </div>
        )}

        {step === 4 && (
          <div>
            <p className="mb-3 text-stone-600">{t('setup.printersText')}</p>
            {printers.length === 0 && <p className="mb-3 rounded-xl bg-stone-50 p-3 text-sm text-stone-600">{t('setup.noPrinters')}</p>}
            <div className="grid gap-3">
              {printers.map((p, i) => {
                const upd = (patch: Partial<PrinterDraft>) => setPrinters((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                return (
                  <div key={i} className="rounded-2xl border border-stone-200 p-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Field label={t('admin.name')}>
                        <Input value={p.name} onChange={(e) => upd({ name: e.target.value })} maxLength={80} />
                      </Field>
                      <Field label={t('printer.lan')} hint={p.address && printerProblem[i] ? <span className="text-red-700">{printerProblem[i]}</span> : undefined}>
                        <Input dir="ltr" value={p.address} onChange={(e) => upd({ address: e.target.value })} placeholder="192.168.1.50" maxLength={120} />
                      </Field>
                      <Field label={t('printer.paper')}>
                        <Select value={p.paper_width} onChange={(e) => upd({ paper_width: Number(e.target.value) as 58 | 80 })}>
                          <option value={80}>80 mm</option>
                          <option value={58}>58 mm</option>
                        </Select>
                      </Field>
                      <Field label={t('printer.useFor')}>
                        <Select value={p.use_for} onChange={(e) => upd({ use_for: e.target.value as PrinterDraft['use_for'] })}>
                          {(['kitchen', 'bar', 'bill', 'all'] as const).map((u) => (
                            <option key={u} value={u}>
                              {t(`printer.use.${u}` as TKey)}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </div>
                    <div className="text-end">
                      <Button size="sm" variant="ghost" className="text-red-700" onClick={() => setPrinters((all) => all.filter((_, j) => j !== i))}>
                        {t('common.delete')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
            {printers.length < 10 && (
              <Button
                variant="secondary"
                className="mt-3"
                onClick={() =>
                  setPrinters((all) => [
                    ...all,
                    { name: all.length === 0 ? 'Kitchen' : all.length === 1 ? 'Counter' : `Printer ${all.length + 1}`, connection: 'lan', address: '', paper_width: 80, use_for: all.length === 0 ? 'kitchen' : all.length === 1 ? 'bill' : 'bar' },
                  ])
                }
              >
                <Icon name="plus" /> {t('setup.addPrinter')}
              </Button>
            )}
          </div>
        )}

        {step === 5 && (
          <dl className="grid gap-2 text-sm">
            {(
              [
                [t('setup.restaurant'), `${form.restaurant_name}${form.restaurant_name_ur ? ` · ${form.restaurant_name_ur}` : ''}`],
                [t('setup.tables'), t('setup.tablesN', { n: form.tables })],
                [t('setup.menu'), form.sample_menu ? t('setup.menuSample') : t('setup.menuEmpty')],
                [t('setup.owner'), `${form.owner_name} · PIN ${'•'.repeat(form.owner_pin.length)}`],
                [t('setup.wifi'), form.wifi_ssid || '—'],
                [t('setup.printers'), printers.map((p) => `${p.name} (${p.address}, ${p.paper_width} mm)`).join(', ') || '—'],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="flex flex-wrap gap-2 rounded-xl bg-stone-50 px-3 py-2">
                <dt className="w-40 text-stone-500">{k}</dt>
                <dd className="min-w-0 flex-1 font-medium">{v}</dd>
              </div>
            ))}
          </dl>
        )}

        {error && <p className="mt-4 rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}

        <div className="mt-6 flex items-center justify-between gap-3">
          <Button variant="secondary" disabled={busy} onClick={() => setStep((s) => s - 1)}>
            {t('setup.back')}
          </Button>
          <div className="flex gap-2">
            {step === 4 && printers.length === 0 && (
              <Button variant="ghost" onClick={() => setStep(5)}>
                {t('setup.skip')}
              </Button>
            )}
            {step < STEPS.length - 1 ? (
              <Button disabled={!canNext} onClick={() => setStep((s) => s + 1)}>
                {t('setup.next')}
              </Button>
            ) : (
              <Button disabled={busy} onClick={finish}>
                {busy ? <Spinner /> : <Icon name="check" />} {t('setup.finish')}
              </Button>
            )}
          </div>
        </div>
      </Card>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-full bg-gradient-to-br from-stone-100 via-stone-50 to-orange-50 px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white">
              <Icon name="qr" className="h-5 w-5" />
            </span>
            IronicXsoft QR Menu
          </div>
          <LangButton />
        </div>
        {children}
      </div>
    </div>
  );
}
