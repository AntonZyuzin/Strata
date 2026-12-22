import type { Connection } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useEffect, useState } from 'react';

/** A break shorter than this is not worth a word, ms. */
const PATIENCE = 1500;

/**
 * The line to the server is down (11 §5): said on a strip under the tabs,
 * with how much waits to be sent — work goes on meanwhile. A page closed
 * with something unsent asks first.
 */
export function LinkStrip(props: { locale: Locale; line: Connection }) {
  const { locale, line } = props;
  const [down, setDown] = useState(false);
  const [unsaved, setUnsaved] = useState(line.unsaved);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (line.state === 'offline') timer = setTimeout(() => setDown(true), PATIENCE);
      else setDown(false);
    };
    look();
    const off = line.subscribe((e) => {
      if (e.type === 'state') look();
      else if (e.type === 'waiting') setUnsaved(e.writes);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [line]);
  useEffect(() => {
    if (!down || unsaved === 0) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [down, unsaved]);
  if (!down) return null;
  const text = t(locale, 'link.offlineHint');
  return (
    <p className="srv-offline" role="status" title={text}>
      <span className="srv-offline-text">{text}</span>
      {unsaved > 0 ? <b>{t(locale, 'link.unsaved', { n: unsaved })}</b> : null}
    </p>
  );
}
