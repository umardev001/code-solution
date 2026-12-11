/** Staff users: name, role, PIN (4-6 digits), active. Owner only. */
import { useState } from 'react';
import { ROLES, type Role, type User } from '@qrmenu/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { errorText, useI18n, type TKey } from '../../lib/i18n';
import { useToast } from '../../lib/hooks';
import { Badge, Button, Card, Field, Icon, Input, Select, Sheet, Toast, Toggle } from '../../components/ui';
import { Loading, PageTitle, useLoad, useToken } from './common';

export function StaffAdmin() {
  const { t } = useI18n();
  const token = useToken();
  const { session } = useAuth();
  const { toast, show } = useToast();
  const users = useLoad(() => api.get<{ users: User[] }>('/admin/users', { token }).then((r) => r.users), [token]);
  const [edit, setEdit] = useState<Partial<User> | null>(null);
  if (!users.data) return <Loading error={users.error} retry={users.reload} />;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      show(ok);
      await users.reload();
      return true;
    } catch (e) {
      show(errorText(t, e), 'error');
      return false;
    }
  };

  return (
    <div>
      <Toast toast={toast} />
      <PageTitle
        actions={
          <Button onClick={() => setEdit({ name: '', role: 'waiter', active: true })}>
            <Icon name="plus" /> {t('admin.addStaff')}
          </Button>
        }
      >
        {t('admin.staff')}
      </PageTitle>
      <Card className="divide-y divide-stone-100">
        {users.data.map((u) => (
          <div key={u.id} className="flex items-center gap-3 p-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-stone-900 font-semibold text-white">{u.name.charAt(0).toUpperCase()}</span>
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                {u.name} {u.id === session?.user.id && <span className="text-xs text-stone-500">({t('admin.you')})</span>}
              </div>
              <div className="flex gap-1.5">
                <Badge color="blue">{t(`role.${u.role}` as TKey)}</Badge>
                {!u.active && <Badge color="red">{t('admin.inactive')}</Badge>}
                {u.locked_until && <Badge color="amber">{t('admin.locked')}</Badge>}
              </div>
            </div>
            <Button size="sm" variant="secondary" onClick={() => setEdit(u)}>
              {t('common.edit')}
            </Button>
          </div>
        ))}
      </Card>
      <p className="mt-3 text-sm text-stone-500">{t('admin.staffHint')}</p>

      {edit && (
        <UserSheet
          user={edit}
          onClose={() => setEdit(null)}
          onSave={async (body) => {
            const ok = await run(() => (edit.id ? api.patch(`/admin/users/${edit.id}`, body, { token }) : api.post('/admin/users', body, { token })), t('admin.saved'));
            if (ok) setEdit(null);
          }}
          onDelete={
            edit.id && edit.id !== session?.user.id
              ? async () => {
                  if (!confirm(t('admin.confirmDelete'))) return;
                  if (await run(() => api.del(`/admin/users/${edit.id}`, { token }), t('admin.deleted'))) setEdit(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

function UserSheet({ user, onClose, onSave, onDelete }: { user: Partial<User>; onClose: () => void; onSave: (b: object) => void; onDelete?: () => void }) {
  const { t } = useI18n();
  const [f, setF] = useState({ name: user.name ?? '', role: (user.role ?? 'waiter') as Role, active: user.active ?? true, pin: '' });
  const isNew = !user.id;
  const pinOk = /^\d{4,6}$/.test(f.pin);
  const valid = f.name.trim() && (isNew ? pinOk : !f.pin || pinOk);
  return (
    <Sheet
      open
      onClose={onClose}
      title={isNew ? t('admin.addStaff') : user.name}
      footer={
        <div className="flex gap-2">
          {onDelete && (
            <Button variant="dangerGhost" onClick={onDelete}>
              {t('common.delete')}
            </Button>
          )}
          <Button
            className="ms-auto"
            disabled={!valid}
            onClick={() => {
              const body: Record<string, unknown> = { name: f.name.trim(), role: f.role, active: f.active };
              if (f.pin) body.pin = f.pin;
              onSave(body);
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <div className="grid gap-3">
        <Field label={t('admin.name')}>
          <Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        </Field>
        <Field label={t('admin.role')}>
          <Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`role.${r}` as TKey)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={isNew ? 'PIN' : t('admin.newPin')} hint={t('admin.pinHint')}>
          <Input inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, '') })} className="font-num tracking-[0.4em]" />
        </Field>
        <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label={t('admin.activeUser')} />
      </div>
    </Sheet>
  );
}
