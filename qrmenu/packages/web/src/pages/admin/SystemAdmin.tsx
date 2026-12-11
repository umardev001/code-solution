/** Server address for phones, version, data folder, connected devices (block a misbehaving phone). */
import type { Device } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useToast } from '../../lib/hooks';
import { Badge, Button, Card, Toast } from '../../components/ui';
import { BackupsCard } from './BackupsCard';
import { fmtTime, Loading, PageTitle, useLoad, useToken } from './common';

interface SystemInfo {
  app: string;
  version: string;
  ip_addresses: string[];
  port: number;
  server_url: string;
  data_dir: string;
  uptime_s: number;
  server_time: number;
  license: { status: string; edition: string | null; days_left: number | null };
  devices: Device[];
  ws_clients: number;
}

export function SystemAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const { toast, show } = useToast();
  const info = useLoad(() => api.get<SystemInfo>('/system/info', { token }), [token]);
  if (!info.data) return <Loading error={info.error} retry={info.reload} />;
  const d = info.data;
  const up = `${Math.floor(d.uptime_s / 3600)}h ${Math.floor((d.uptime_s % 3600) / 60)}m`;
  const block = async (dev: Device) => {
    try {
      await api.post(`/devices/${dev.id}/${dev.blocked ? 'unblock' : 'block'}`, undefined, { token });
      await info.reload();
    } catch (e) {
      show(errorText(t, e), 'error');
    }
  };
  const rows: [string, React.ReactNode][] = [
    [t('admin.serverUrl'), <span className="font-num text-lg font-semibold text-brand-700">{d.server_url}</span>],
    [t('admin.ipAddresses'), <span className="font-num">{d.ip_addresses.join(', ') || '—'}</span>],
    ['Port', <span className="font-num">{d.port}</span>],
    [t('admin.version'), <span className="font-num">{d.version}</span>],
    [t('admin.license'), `${t(`lic.status.${d.license.status}` as TKey)}${d.license.edition ? ` · ${d.license.edition.toUpperCase()}` : ''}${d.license.days_left !== null ? ` · ${t('lic.daysLeft', { n: d.license.days_left })}` : ''}`],
    [t('admin.dataFolder'), <span className="font-num break-all text-sm">{d.data_dir}</span>],
    [t('admin.uptime'), <span className="font-num">{up}</span>],
    [t('admin.liveScreens'), <span className="font-num">{d.ws_clients}</span>],
  ];
  return (
    <div>
      <Toast toast={toast} />
      <PageTitle actions={<Button variant="secondary" onClick={info.reload}>{t('common.retry')}</Button>}>{t('admin.system')}</PageTitle>
      <Card className="mb-4 divide-y divide-stone-100" >
        {rows.map(([k, v]) => (
          <div key={String(k)} className="flex flex-wrap items-center gap-2 px-4 py-2.5" dir="ltr">
            <span className="w-40 text-sm text-stone-500">{k}</span>
            <span className="min-w-0 flex-1">{v}</span>
          </div>
        ))}
      </Card>
      <p className="mb-6 text-sm text-stone-600">{t('admin.ipHint')}</p>

      <BackupsCard show={show} />

      <h3 className="mb-2 font-semibold">{t('admin.devices')}</h3>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-stone-100">
            {d.devices.map((dev) => (
              <tr key={dev.id}>
                <td className="px-4 py-2">
                  <span className={`me-2 inline-block h-2.5 w-2.5 rounded-full ${dev.online ? 'bg-emerald-500' : 'bg-stone-300'}`} />
                  {dev.name || dev.id.slice(0, 10)}
                </td>
                <td className="px-2 py-2">
                  <Badge color={dev.kind === 'staff' ? 'blue' : 'stone'}>{dev.kind}</Badge>
                  {dev.blocked && (
                    <Badge color="red" className="ms-1">
                      {t('admin.blocked')}
                    </Badge>
                  )}
                </td>
                <td className="font-num px-2 py-2 text-stone-500">{dev.ip}</td>
                <td className="px-2 py-2 text-xs text-stone-500">{fmtTime(dev.last_seen)}</td>
                <td className="px-4 py-2 text-end">
                  {dev.kind === 'customer' && (
                    <Button size="sm" variant={dev.blocked ? 'secondary' : 'ghost'} className={dev.blocked ? '' : 'text-red-700'} onClick={() => block(dev)}>
                      {dev.blocked ? t('admin.unblock') : t('admin.block')}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {d.devices.length === 0 && (
              <tr>
                <td className="p-6 text-center text-stone-500">—</td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
