import { type Locale, type MessageKey, t } from '@strata/i18n';
import { CONCEPTS, type ConceptId } from '@strata/view3d/pixel';
import { useEffect, useRef, useState } from 'react';
import { type DataId, loadModel } from './data';
import { View3dScreen } from './screen';
import './view3d.css';

/**
 * Spike S12: the 3D view's concepts on one screen, outside the product —
 * `?proto&view3d=relief|floors|loom`, `&data=synth|vsynth|v10k`, `&n=`
 * (nodes of the synthetic set or notes of V-10k), `&px=1|2` (the scene's
 * pixel in units `u`). React draws the bar only; the rest is `View3dScreen`.
 */

const NAME: Record<ConceptId, MessageKey> = {
  relief: 'view3d.concept.relief',
  floors: 'view3d.concept.floors',
  loom: 'view3d.concept.loom',
};

function fromUrl() {
  const q = new URLSearchParams(window.location.search);
  const c = q.get('view3d');
  const d = q.get('data');
  return {
    concept: (CONCEPTS as readonly string[]).includes(c ?? '') ? (c as ConceptId) : 'relief',
    data: (d === 'synth' || d === 'v10k' ? d : 'vsynth') as DataId,
    n: Number(q.get('n')) || (d === 'v10k' ? 10_000 : 1200),
    px: q.get('px') === '2' ? 2 : 1,
  };
}

export function View3dProto({ locale }: { locale: Locale }) {
  const [start] = useState(fromUrl);
  const [concept, setConcept] = useState<ConceptId>(start.concept);
  const host = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLDivElement>(null);
  const screen = useRef<View3dScreen | null>(null);

  useEffect(() => {
    let dead = false;
    const say = (text: string) => {
      if (status.current) status.current.textContent = text;
    };
    say(t(locale, 'view3d.loading'));
    loadModel(start.data, start.n, locale)
      .then((model) => {
        if (dead || !host.current) return;
        try {
          screen.current = new View3dScreen(
            host.current,
            model,
            locale,
            start.px,
            start.concept,
            status.current,
          );
          // The e2e and the spike's shots drive it (as `__strataWs` the workspace).
          (window as unknown as { __v3?: View3dScreen }).__v3 = screen.current;
          host.current.dataset.ready = '1';
          host.current.focus({ preventScroll: true });
        } catch {
          say(t(locale, 'view3d.noWebgl'));
        }
      })
      .catch((e: unknown) => say(t(locale, 'view3d.failed', { message: String(e) })));
    return () => {
      dead = true;
      screen.current?.destroy();
      screen.current = null;
    };
  }, [locale, start]);

  const pick = (c: ConceptId) => {
    setConcept(c);
    screen.current?.setConcept(c);
    const q = new URLSearchParams(window.location.search);
    q.set('view3d', c);
    window.history.replaceState(null, '', `?${q.toString().replace(/=(?=&|$)/g, '')}`);
  };

  return (
    <div
      ref={host}
      className="v3"
      role="application"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the canvas host takes the view's keys (Q, E, H, F, Enter, Esc, arrows)
      tabIndex={0}
      aria-label={t(locale, 'view3d.canvas')}
    >
      <div className="v3-bar">
        <fieldset className="segmented" aria-label={t(locale, 'view3d.concept')}>
          {CONCEPTS.map((c) => (
            <label key={c} className={c === concept ? 'is-active' : undefined}>
              <input
                type="radio"
                name="v3-concept"
                checked={c === concept}
                onChange={() => pick(c)}
              />
              {t(locale, NAME[c])}
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          title={t(locale, 'view3d.turnLeft')}
          onClick={() => screen.current?.turn(-1)}
        >
          Q
        </button>
        <button
          type="button"
          title={t(locale, 'view3d.turnRight')}
          onClick={() => screen.current?.turn(1)}
        >
          E
        </button>
        <button
          type="button"
          title={t(locale, 'view3d.home')}
          onClick={() => screen.current?.home()}
        >
          H
        </button>
      </div>
      <div ref={status} className="v3-status" />
    </div>
  );
}
