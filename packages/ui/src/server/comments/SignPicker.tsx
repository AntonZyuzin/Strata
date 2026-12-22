import { type Locale, t } from '@strata/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** The signs a comment is answered with (06 §20.1): drawn by the system's own font. */
export const SIGNS = [
  ...['👍', '👎', '❤️', '😀', '😂', '😍', '🤔', '😮'],
  ...['😢', '😡', '🎉', '👏', '🙏', '🤝', '👌', '💪'],
  ...['🔥', '⭐', '🚀', '👀', '✅', '❌', '❓', '💡'],
] as const;
const COLUMNS = 8;

/** The signs in a small grid by the button that asked: arrows walk it, `Enter` takes one. */
export function SignPicker(props: {
  locale: Locale;
  /** The button's box: the grid stands under it, or over. */
  by: DOMRect;
  onPick: (sign: string) => void;
  onClose: () => void;
}) {
  const { by, onClose } = props;
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x: by.left, y: by.bottom });
  const [current, setCurrent] = useState(0);

  useLayoutEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    setAt({
      x: Math.max(0, Math.min(by.left, window.innerWidth - r.width)),
      y: by.bottom + r.height > window.innerHeight ? Math.max(0, by.top - r.height) : by.bottom,
    });
  }, [by]);
  useEffect(() => {
    box.current?.querySelectorAll('button')[current]?.focus();
  }, [current]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('pointerdown', away, true);
    return () => window.removeEventListener('pointerdown', away, true);
  }, [onClose]);

  const STEP: Record<string, number> = {
    ArrowRight: 1,
    ArrowLeft: -1,
    ArrowDown: COLUMNS,
    ArrowUp: -COLUMNS,
  };
  return createPortal(
    <div
      ref={box}
      className="cmt-signs"
      data-own-keys
      role="menu"
      tabIndex={-1}
      aria-label={t(props.locale, 'cmt.signs')}
      style={{ left: at.x, top: at.y }}
      onKeyDown={(e) => {
        e.stopPropagation();
        const step = STEP[e.key];
        if (step !== undefined) {
          const next = current + step;
          if (next >= 0 && next < SIGNS.length) setCurrent(next);
        } else if (e.key === 'Escape' || e.key === 'Tab') onClose();
        else return;
        e.preventDefault();
      }}
    >
      {SIGNS.map((s, i) => (
        <button
          key={s}
          type="button"
          role="menuitem"
          className="cmt-sign"
          tabIndex={i === current ? 0 : -1}
          onClick={() => props.onPick(s)}
        >
          {s}
        </button>
      ))}
    </div>,
    document.body,
  );
}
