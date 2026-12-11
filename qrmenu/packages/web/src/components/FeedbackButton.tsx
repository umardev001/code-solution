/** Phase 6 (pilot): "Report a problem" on every staff screen. The owner reads it in Admin → Support. */
import { useState } from 'react';
import { useLocation } from 'react-router';
import type { Feedback } from '@qrmenu/shared';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { errorText, useI18n, type TKey } from '../lib/i18n';
import { Button, cx, Field, Icon, Sheet, Textarea } from './ui';

const CATEGORIES: Feedback['category'][] = ['problem', 'idea', 'question'];

export function FeedbackButton({ dark, onSent }: { dark?: boolean; onSent: (text: string) => void }) {
  const { session } = useAuth();
  const { t } = useI18n();
  const screen = useLocation().pathname;
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<Feedback['category']>('problem');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!session) return null;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/feedback', { category, text: text.trim(), screen: screen.slice(0, 80) }, { token: session.token });
      setOpen(false);
      setText('');
      setCategory('problem');
      onSent(t('fb.sent'));
    } catch (e) {
      setError(errorText(t, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={cx('flex items-center gap-1.5 rounded-xl px-1.5 py-1.5 text-sm sm:px-2', dark ? 'hover:bg-stone-800' : 'hover:bg-stone-100')}
        title={t('fb.button')}
        aria-label={t('fb.button')}
      >
        <Icon name="chat" />
        <span className="hidden lg:inline">{t('fb.button')}</span>
      </button>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title={t('fb.title')}
        footer={
          <Button className="w-full" onClick={send} disabled={busy || text.trim().length < 3}>
            {t('fb.send')}
          </Button>
        }
      >
        <div className="space-y-4 text-stone-900">
          <p className="text-sm text-stone-600">{t('fb.hint')}</p>
          <div className="flex gap-2" role="radiogroup">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                role="radio"
                aria-checked={category === c}
                onClick={() => setCategory(c)}
                className={cx('flex-1 rounded-xl px-3 py-2 text-sm font-semibold ring-1', category === c ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-stone-700 ring-stone-300')}
              >
                {t(`fb.cat.${c}` as TKey)}
              </button>
            ))}
          </div>
          <Field label={t('fb.text')}>
            <Textarea rows={5} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder={t('fb.placeholder')} autoFocus />
          </Field>
          {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        </div>
      </Sheet>
    </>
  );
}
