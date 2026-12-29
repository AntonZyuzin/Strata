import type { Role } from '@strata/backend';
import { people } from '@strata/design-tokens';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { keepTab } from '../focusTrap';
import { Icon } from '../icons/Icon';
import { Glyph } from '../TabBar';

/**
 * A window over the dimmed screen: `Tab` stays inside, `Esc` and × close it,
 * the focus comes back to what opened it (WAI-ARIA, the dialog pattern). It
 * takes every key: nothing behind it hears them.
 */
export function Modal(props: {
  title: string;
  className?: string | undefined;
  /** `alertdialog` — a question that interrupts. */
  role?: 'dialog' | 'alertdialog';
  /** × on the plate; none — the window has its own «Отмена». */
  closeLabel?: string | undefined;
  onClose: () => void;
  /** Sent by `Enter` in a field. */
  onSubmit?: (() => void) | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const box = useRef<HTMLElement>(null);
  const closeRef = useRef(props.onClose);
  closeRef.current = props.onClose;
  useEffect(() => {
    const from = document.activeElement;
    const el = box.current;
    (el?.querySelector<HTMLElement>('[data-first]') ?? el)?.focus();
    // If an active button inside becomes `disabled` (e.g. while `busy` or after
    // saving), browsers drop focus to `document.body`; keep `Esc`/`Tab` alive.
    const onWinKey = (e: KeyboardEvent) => {
      const root = box.current;
      if (!root) return;
      const active = document.activeElement;
      if (active && root.contains(active)) return;
      if (active && active !== document.body && active !== document.documentElement) return;
      if (e.key === 'Tab') {
        e.stopPropagation();
        keepTab(e as unknown as React.KeyboardEvent, root);
      } else if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onWinKey);
    return () => {
      window.removeEventListener('keydown', onWinKey);
      if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, []);
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    keepTab(e, box.current);
    if (e.key === 'Escape' && !e.defaultPrevented) props.onClose();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    props.onSubmit?.();
  };
  const plate = (
    <header className="window-title">
      <h2 id={`${id}-title`} title={props.title}>
        {props.title}
      </h2>
      {props.closeLabel ? (
        <button
          type="button"
          className="window-close"
          aria-label={props.closeLabel}
          title={props.closeLabel}
          onClick={props.onClose}
        >
          ×
        </button>
      ) : null}
    </header>
  );
  const shared = {
    className: ['window', 'dialog', props.className].filter(Boolean).join(' '),
    role: props.role ?? 'dialog',
    'aria-modal': true,
    'aria-labelledby': `${id}-title`,
    tabIndex: -1,
    onKeyDown: keys,
  } as const;
  return (
    <div className="dialog-backdrop">
      {props.onSubmit ? (
        <form
          ref={(el) => {
            box.current = el;
          }}
          noValidate
          onSubmit={submit}
          {...shared}
        >
          {plate}
          {props.children}
        </form>
      ) : (
        <section ref={box} {...shared}>
          {plate}
          {props.children}
        </section>
      )}
    </div>
  );
}

/** A question before what is not taken back lightly (07 §8.2): «Отмена» is the default, with the focus. */
export function Confirm(props: {
  locale: Locale;
  title: string;
  text: string;
  action: string;
  /** The action deletes: its button has the trash before the verb. */
  deletes?: boolean | undefined;
  /** What it came to when it failed: the question stays. */
  error?: string | null | undefined;
  busy?: boolean | undefined;
  /**
   * A question that warns of nothing: its «no» is an answer of its own, not
   * the way back `Esc` is, and the action is what `Enter` does.
   */
  no?: { label: string; run: () => void } | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { locale, no } = props;
  return (
    <Modal title={props.title} role="alertdialog" className="srv-confirm" onClose={props.onCancel}>
      <div className="window-body">
        <p className="srv-text">{props.text}</p>
        <Failure text={props.error ?? null} />
        <div className="dialog-actions">
          <button
            type="button"
            className={no ? undefined : 'is-default'}
            data-first={!no || undefined}
            onClick={no?.run ?? props.onCancel}
          >
            {no?.label ?? t(locale, 'home.cancel')}
          </button>
          <button
            type="button"
            className={props.deletes ? 'is-danger' : no ? 'is-default' : undefined}
            data-first={no !== undefined || undefined}
            disabled={props.busy}
            onClick={props.onConfirm}
          >
            {props.deletes ? <Icon name="trash" /> : null}
            <span>{props.action}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** What went wrong, on a line kept for it: the window does not jump. */
export function Failure(props: { text: string | null; id?: string | undefined }) {
  return (
    <p className="srv-failure" id={props.id} role="alert" title={props.text ?? undefined}>
      {props.text}
    </p>
  );
}

/** The rest of what may be done with a row or a card: its menu, under the button. */
export function MoreButton(props: {
  label: string;
  /** A plate's own button instead of a row's. */
  className?: string | undefined;
  disabled?: boolean | undefined;
  onOpen: (x: number, y: number) => void;
}) {
  return (
    <button
      type="button"
      className={props.className ?? 'icon-button srv-more'}
      aria-label={props.label}
      aria-haspopup="menu"
      title={props.label}
      disabled={props.disabled}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        props.onOpen(r.left, r.bottom);
      }}
    >
      <Glyph name="unfolded" />
    </button>
  );
}

const buttonOf = (at: EventTarget) => (at instanceof Element ? at.closest('button') : null);

/**
 * A pressed button has the keys, as in Chromium: WebKit takes them from
 * where they were and gives them to nobody, and a window the button opened
 * would not know whom to give them back. For the element all of it is in.
 */
export function usePressedFocus() {
  const pressed = useRef<Element | null>(null);
  return {
    // A press that is to leave the keys where they are says so itself.
    onMouseDown: (e: React.MouseEvent) => {
      pressed.current = e.defaultPrevented ? null : buttonOf(e.target);
    },
    onClickCapture: (e: React.MouseEvent) => {
      const b = buttonOf(e.target);
      const now = document.activeElement;
      if (b && b === pressed.current && b !== now && (now === null || now.contains(b))) {
        b.focus({ preventScroll: true });
      }
      pressed.current = null;
    },
  };
}

/** A label over its field; the field takes the row's width. */
export function Field(props: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className="srv-field">
      <span className="srv-label">{props.label}</span>
      {props.children}
    </label>
  );
}

/** A password with an eye that shows it (typed on a phone, dictated by an administrator). */
export function PasswordField(props: {
  locale: Locale;
  label: string;
  value: string;
  onValue: (v: string) => void;
  autoComplete: string;
  placeholder?: string | undefined;
  title?: string | undefined;
  invalid?: boolean | undefined;
  describedBy?: string | undefined;
  inputRef?: React.Ref<HTMLInputElement> | undefined;
  first?: boolean | undefined;
}) {
  const [shown, setShown] = useState(false);
  return (
    <Field label={props.label}>
      <span className="srv-password">
        <input
          ref={props.inputRef}
          className="field"
          type={shown ? 'text' : 'password'}
          value={props.value}
          placeholder={props.placeholder}
          title={props.title}
          autoComplete={props.autoComplete}
          aria-invalid={props.invalid || undefined}
          aria-describedby={props.describedBy}
          spellCheck={false}
          autoCapitalize="none"
          maxLength={200}
          data-first={props.first || undefined}
          onChange={(e) => props.onValue(e.currentTarget.value)}
        />
        <button
          type="button"
          className="srv-eye"
          aria-label={t(props.locale, 'sign.show')}
          title={t(props.locale, 'sign.show')}
          aria-pressed={shown}
          onClick={() => setShown((s) => !s)}
        >
          <Glyph name="eye" />
        </button>
      </span>
    </Field>
  );
}

/** A person's colour: theirs on every device, by the account's id. */
export function personColor(id: string): string {
  let h = 0;
  for (const c of id) h = (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0;
  return people[h % people.length] as string;
}

/** A person's mark: the first letter on their colour. Their name stands beside it, or in the tooltip. */
export function Avatar(props: { id: string; name: string; titled?: boolean | undefined }) {
  const letter = ([...props.name.trim()][0] ?? '·').toUpperCase();
  const style = { '--person': personColor(props.id) } as CSSProperties;
  return props.titled ? (
    <span
      className="srv-avatar"
      style={style}
      role="img"
      aria-label={props.name}
      title={props.name}
    >
      {letter}
    </span>
  ) : (
    <span className="srv-avatar" style={style} aria-hidden="true">
      {letter}
    </span>
  );
}

export function roleName(locale: Locale, role: Role | null): string {
  return t(locale, `role.${role ?? 'none'}` as MessageKey);
}

/** What else a role's list may do with the person: pass the ownership, take the access away. */
export interface RoleDeed {
  key: string;
  label: string;
  run: () => void;
}

/** A role in a list: the ones that may be given, then what else may be done with the person. */
export function RoleSelect(props: {
  locale: Locale;
  label: string;
  value: Role | null;
  roles: readonly (Role | null)[];
  hints?: ((r: Role) => string) | undefined;
  deeds?: readonly RoleDeed[] | undefined;
  disabled?: boolean | undefined;
  onRole: (r: Role | null) => void;
}) {
  const { locale, deeds = [] } = props;
  return (
    <select
      className="field srv-role"
      aria-label={props.label}
      title={props.value && props.hints ? props.hints(props.value) : undefined}
      disabled={props.disabled}
      value={props.value ?? 'none'}
      onChange={(e) => {
        const v = e.currentTarget.value;
        const deed = deeds.find((d) => `:${d.key}` === v);
        if (deed) deed.run();
        else props.onRole(v === 'none' ? null : (v as Role));
      }}
    >
      {props.roles.map((r) => (
        <option key={r ?? 'none'} value={r ?? 'none'}>
          {roleName(locale, r)}
        </option>
      ))}
      {deeds.length > 0 ? <hr /> : null}
      {deeds.map((d) => (
        <option key={d.key} value={`:${d.key}`}>
          {d.label}
        </option>
      ))}
    </select>
  );
}
