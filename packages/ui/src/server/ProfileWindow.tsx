import { type Me, type ServerApi, ServerError } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useRef, useState } from 'react';
import { serverErrorText } from './page';
import { Failure, Field, Modal, PasswordField } from './parts';

/** One's account: the name others see, the password, the way out of every device. */
export function ProfileWindow(props: {
  locale: Locale;
  api: ServerApi;
  me: Me;
  passwordMin: number;
  onMe: (me: Me) => void;
  /** Signed out everywhere, here too. */
  onOut: () => void;
  onClose: () => void;
}) {
  const { locale, api, me } = props;
  const [name, setName] = useState(me.name);
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [said, setSaid] = useState<string | null>(null);
  const oldAt = useRef<HTMLInputElement>(null);
  const nextAt = useRef<HTMLInputElement>(null);

  const run = async (f: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    setSaid(null);
    try {
      await f();
    } catch (e) {
      setFailed(e);
      if (e instanceof ServerError) {
        if (e.code === 'wrong') oldAt.current?.select();
        else if (e.code === 'weak-password' || e.code === 'same-password') nextAt.current?.select();
      }
    } finally {
      setBusy(false);
    }
  };
  const rename = () =>
    name.trim() && name.trim() !== me.name
      ? run(async () => {
          const m = await api.setName(name.trim());
          setName(m.name);
          props.onMe(m);
          setSaid(t(locale, 'admin.saved'));
        })
      : undefined;
  const wrongOld = failed instanceof ServerError && failed.code === 'wrong';

  return (
    <Modal
      title={t(locale, 'account.title')}
      className="srv-profile"
      closeLabel={t(locale, 'window.close')}
      onClose={props.onClose}
    >
      <div className="window-body srv-form">
        <form
          className="srv-row"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
        >
          <Field label={t(locale, 'sign.name')}>
            <input
              className="field"
              data-first
              value={name}
              maxLength={80}
              autoComplete="name"
              title={t(locale, 'sign.namePlaceholder')}
              onChange={(e) => setName(e.currentTarget.value)}
            />
          </Field>
          <button type="submit" disabled={busy || !name.trim() || name.trim() === me.name}>
            {t(locale, 'account.save')}
          </button>
        </form>
        <hr className="divider" />
        <form
          className="srv-form"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api.setPassword(old, next);
              setOld('');
              setNext('');
              setSaid(t(locale, 'account.passwordChanged'));
            });
          }}
        >
          {/* For password managers: whose password it is. */}
          <input
            className="sr-only"
            readOnly
            tabIndex={-1}
            autoComplete="username"
            value={me.login}
            aria-hidden="true"
          />
          <PasswordField
            locale={locale}
            label={t(locale, 'account.oldPassword')}
            value={old}
            onValue={setOld}
            autoComplete="current-password"
            invalid={wrongOld}
            inputRef={oldAt}
          />
          <PasswordField
            locale={locale}
            label={t(locale, 'account.newPassword')}
            value={next}
            onValue={setNext}
            autoComplete="new-password"
            placeholder={t(locale, 'sign.passwordPlaceholder', { n: props.passwordMin })}
            inputRef={nextAt}
          />
          {failed !== null ? (
            <Failure
              text={wrongOld ? t(locale, 'account.wrongOld') : serverErrorText(locale, failed)}
            />
          ) : (
            <p className="srv-said" role="status" title={said ?? undefined}>
              {said}
            </p>
          )}
          <div className="dialog-actions">
            <button
              type="button"
              className="srv-left"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api.signOutAll();
                  props.onOut();
                })
              }
            >
              {t(locale, 'account.signOutAll')}
            </button>
            <button type="submit" className="is-default" disabled={busy || !old || !next}>
              {t(locale, 'account.changePassword')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
