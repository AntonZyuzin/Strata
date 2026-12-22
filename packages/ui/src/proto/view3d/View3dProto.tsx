import type { NodeKind } from '@strata/backend';
import type { GlyphName } from '@strata/design-tokens';
import { formatNumber, type Locale, type MessageKey, t } from '@strata/i18n';
import { FLAG, insideOf, isCluster, KIND, STATE } from '@strata/view3d/pixel';
import {
  type KeyboardEvent as ReactKey,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Icon, nodeIcon } from '../../icons/Icon';
import { pointerMoved } from '../../pointer';
import { Glyph } from '../../TabBar';
import { type DataId, kindKey, loadModel } from './data';
import { SpaceStage } from './stage';
import './view3d.css';

/**
 * Spike S12: «Стан», the space as bookcases round a ring, outside the
 * product — `?proto&view3d=loom`, `&data=demo|synth|vsynth|v10k`, `&n=`
 * (nodes of the synthetic set or notes of V-10k), `&px=1|2` (a scene pixel
 * in units `u`), `&stats` (frame times). The picture is `SpaceStage`; here
 * is the Chrome over it: the path, the search, the card, the legend.
 */

const KINDS: readonly { id: number; kind: NodeKind }[] = [
  { id: KIND.network, kind: 'network' },
  { id: KIND.project, kind: 'project' },
  { id: KIND.task, kind: 'task' },
  { id: KIND.note, kind: 'note' },
  { id: KIND.board, kind: 'board' },
  { id: KIND.checklist, kind: 'checklist' },
  { id: KIND.asset, kind: 'asset' },
];

/** An asset of the prototype has no file: it is a picture, as its figure is. */
function KindIcon({ kind }: { kind: number }) {
  const k = KINDS.find((i) => i.id === kind)?.kind ?? 'note';
  return <Icon name={k === 'asset' ? 'filetype-image' : nodeIcon(k)} />;
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

function fromUrl() {
  const q = new URLSearchParams(window.location.search);
  const d = q.get('data');
  return {
    data: (['synth', 'vsynth', 'v10k'].includes(d ?? '') ? d : 'demo') as DataId,
    n: Number(q.get('n')) || (d === 'v10k' ? 10_000 : 1200),
    px: q.get('px') === '2' ? 2 : 1,
    stats: q.has('stats'),
  };
}

export function View3dProto({ locale }: { locale: Locale }) {
  const [start] = useState(fromUrl);
  const host = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<SpaceStage | null>(null);
  const [said, say] = useState<string | null>(() => t(locale, 'view3d.loading'));

  useEffect(() => {
    let dead = false;
    let made: SpaceStage | null = null;
    loadModel(start.data, start.n, locale)
      .then((model) => {
        if (dead || !host.current) return;
        try {
          made = new SpaceStage(host.current, model, locale, start.px);
        } catch {
          say(t(locale, 'view3d.noWebgl'));
          return;
        }
        // The e2e and the spike's shots drive it (as `__strataWs` the workspace).
        (window as unknown as { __v3?: SpaceStage }).__v3 = made;
        say(null);
        setStage(made);
      })
      .catch((e: unknown) => say(t(locale, 'view3d.failed', { message: String(e) })));
    return () => {
      dead = true;
      made?.destroy();
      setStage(null);
    };
  }, [locale, start]);

  return (
    // Ready once the keys and the buttons are there as well.
    <div ref={host} className="v3" data-ready={stage ? '1' : undefined}>
      {stage && <Chrome stage={stage} locale={locale} />}
      {stage && start.stats && <Stats stage={stage} locale={locale} />}
      {said && (
        <p className="v3-said" role="status">
          {said}
        </p>
      )}
    </div>
  );
}

function Chrome({ stage, locale }: { stage: SpaceStage; locale: Locale }) {
  const state = useSyncExternalStore(stage.subscribe, stage.snapshot);
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const { chosen } = state;
  const listed = open && state.query.trim() !== '';
  const panel = listed || chosen >= 0;

  // The picture's middle is that of what the panel leaves free.
  useLayoutEffect(() => {
    const el = side.current;
    stage.setPanel(panel && el && el.offsetWidth * 2 < window.innerWidth ? el.offsetWidth + 8 : 0);
  }, [stage, panel]);

  // Names of the picture keep off the Chrome: its boxes change with what it shows.
  useLayoutEffect(() => {
    const root = side.current?.parentElement;
    if (!root) return;
    const tell = () =>
      stage.setChrome(
        [...root.querySelectorAll('.v3-side > *, .v3-legend, .v3-path, .v3-stats')].map((el) =>
          el.getBoundingClientRect(),
        ),
      );
    const watch = new ResizeObserver(tell);
    for (const el of root.querySelectorAll('.v3-side, .v3-side > *, .v3-legend, .v3-path'))
      watch.observe(el);
    tell();
    return () => watch.disconnect();
  });

  useEffect(() => {
    let timer = 0;
    stage.onOpen = (b) => {
      setToast(t(locale, 'view3d.to2d', { name: stage.name(b) }));
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setToast(null), 2400);
    };
    return () => {
      window.clearTimeout(timer);
      stage.onOpen = null;
    };
  }, [stage, locale]);

  // What had the focus may be gone with the card or the list: the picture takes it.
  useEffect(() => {
    // A frame later: on its way from one control to the next the focus is on none.
    const id = requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) stage.focus();
    });
    return () => cancelAnimationFrame(id);
  });

  // A button pressed with the mouse leaves the keys to the picture (06 §1.1); from the keyboard it keeps them.
  useEffect(() => {
    const root = side.current?.parentElement;
    const back = (e: MouseEvent) => {
      const button = e.detail > 0 && e.target instanceof Element && e.target.closest('button');
      if (button && !button.closest('.v3-find')) stage.focus();
    };
    root?.addEventListener('click', back);
    return () => root?.removeEventListener('click', back);
  }, [stage]);

  // Movement keys are held, not pressed: they drive while they are down.
  useEffect(() => {
    const down = new Set<string>();
    const tell = (fast: boolean) => {
      const way = (plus: string, minus: string) =>
        (down.has(plus) ? 1 : 0) - (down.has(minus) ? 1 : 0);
      const speed = fast ? 2.5 : 1;
      stage.drive(way('KeyD', 'KeyA') * speed, way('KeyW', 'KeyS') * speed);
    };
    const press = (e: KeyboardEvent) => {
      if (!/^(Key[WASD]|Shift(Left|Right))$/.test(e.code) || e.ctrlKey || e.metaKey || e.altKey)
        return;
      if (e.target instanceof HTMLElement && e.target.closest('input')) return;
      if (e.code.startsWith('Key')) down.add(e.code);
      if (down.size) tell(e.shiftKey);
    };
    const lift = (e: KeyboardEvent) => {
      // With `⌘` down macOS says nothing of other keys let go.
      if (e.key === 'Meta') down.clear();
      if (down.delete(e.code) || e.key === 'Shift' || e.key === 'Meta') tell(e.shiftKey);
    };
    const stop = () => {
      down.clear();
      tell(false);
    };
    window.addEventListener('keydown', press);
    window.addEventListener('keyup', lift);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('keydown', press);
      window.removeEventListener('keyup', lift);
      window.removeEventListener('blur', stop);
      stop();
    };
  }, [stage]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyF') {
        e.preventDefault();
        field.current?.focus();
        field.current?.select();
        setOpen(true);
        return;
      }
      // A field keeps all its keys, a button those that press it.
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el?.closest('input')) return;
      if (el?.closest('button') && (e.key === 'Enter' || e.key === ' ')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (stageKey(stage, e)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stage]);

  const take = (b: number | undefined) => {
    if (b === undefined) return;
    setOpen(false);
    stage.choose(b);
    stage.focus();
  };
  const clear = () => {
    stage.search('');
    setOpen(false);
  };

  const onField = (e: ReactKey<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      setOpen(true);
      stage.setRow(state.row + (e.key === 'ArrowDown' ? 1 : -1));
    } else if (e.key === 'Enter') {
      if (state.row >= state.listed) stage.listMore();
      else take(state.found[state.row]);
    } else if (e.key === 'Escape') {
      if (state.query) clear();
      else stage.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <Path stage={stage} locale={locale} chosen={chosen} />
      <div className="v3-side" ref={side}>
        <search className="v3-find">
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-expanded={listed}
            aria-controls="v3-found"
            aria-autocomplete="list"
            aria-activedescendant={
              listed && state.found.length ? `v3-found-${state.row}` : undefined
            }
            aria-label={t(locale, 'view3d.search')}
            placeholder={t(locale, 'view3d.search')}
            title={`${t(locale, 'view3d.search')} (${MAC ? '⌘F' : 'Ctrl+F'})`}
            value={state.query}
            spellCheck={false}
            autoComplete="off"
            onFocus={() => setOpen(true)}
            // A press at the picture leaves the field: the list gives its place to the card.
            onBlur={(e) => {
              if (!e.relatedTarget?.closest('.v3-find')) setOpen(false);
            }}
            onChange={(e) => {
              setOpen(true);
              stage.search(e.target.value);
            }}
            onKeyDown={onField}
          />
          {state.query !== '' && (
            <button
              type="button"
              className="v3-icon"
              title={t(locale, 'view3d.clear')}
              aria-label={t(locale, 'view3d.clear')}
              onClick={() => {
                clear();
                field.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </search>
        {listed ? (
          <Found stage={stage} locale={locale} onTake={take} />
        ) : (
          chosen >= 0 && <Card key={chosen} stage={stage} locale={locale} body={chosen} />
        )}
        <Controls stage={stage} locale={locale} />
      </div>
      <Legend stage={stage} locale={locale} />
      <p className="sr-only" role="status">
        {chosen >= 0 && `${stage.name(chosen)}, ${t(locale, whatIs(stage, chosen))}`}
      </p>
      {toast && (
        <div className="toast v3-toast" role="status">
          <span>{toast}</span>
        </div>
      )}
    </>
  );
}

/** Keys of the picture (S12 §9.5); true — taken. */
function stageKey(stage: SpaceStage, e: KeyboardEvent): boolean {
  // A key held down repeats walks, turns and zooms; what is done once is done once.
  if (e.repeat && /^(Enter|Escape|Key[HFUI])$/.test(e.code)) return true;
  const arrow = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down',
  } as const;
  const step = arrow[e.key as keyof typeof arrow];
  if (step) {
    if (!e.shiftKey) stage.walk(step);
    else stage.nudge(step);
    return true;
  }
  if (e.key === '+' || e.key === '=') stage.zoom(1);
  else if (e.key === '-') stage.zoom(-1);
  else if (e.key === 'Enter') stage.open();
  else if (e.key === 'Escape') {
    if (stage.state.query) stage.search('');
    else if (stage.state.chosen >= 0) stage.release();
    else stage.home();
  } else if (e.code === 'KeyQ') stage.turn(-1);
  else if (e.code === 'KeyE') stage.turn(1);
  else if (e.code === 'KeyH') stage.home();
  else if (e.code === 'KeyF') stage.approach();
  else if (e.code === 'KeyU') stage.up();
  else if (e.code === 'KeyI') stage.into();
  else return false;
  return true;
}

/** From the space down to what is chosen: every step flies there. */
function Path({ stage, locale, chosen }: { stage: SpaceStage; locale: Locale; chosen: number }) {
  const path = chosen > 0 ? stage.path(chosen).slice(1) : [];
  return (
    <nav className="v3-path" aria-label={t(locale, 'view3d.path')}>
      <button
        type="button"
        title={t(locale, 'view3d.home')}
        aria-current={path.length ? undefined : 'location'}
        onClick={() => {
          stage.release();
          stage.home();
        }}
      >
        <Glyph name="logo" />
        <span>{stage.model.label}</span>
      </button>
      {path.map((b, i) => (
        <button
          key={b}
          type="button"
          title={stage.name(b)}
          aria-current={i === path.length - 1 ? 'location' : undefined}
          onClick={() => stage.choose(b)}
        >
          <span aria-hidden="true">/</span>
          <span>{stage.name(b)}</span>
        </button>
      ))}
    </nav>
  );
}

function Found({
  stage,
  locale,
  onTake,
}: {
  stage: SpaceStage;
  locale: Locale;
  onTake: (b: number) => void;
}) {
  const { found, row, listed } = useSyncExternalStore(stage.subscribe, stage.snapshot);
  const list = useRef<HTMLDivElement>(null);
  const [moved] = useState(pointerMoved);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row that is on moves into sight
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [row]);
  return (
    // The field keeps the focus, whatever of the list is pressed.
    // biome-ignore lint/a11y/noStaticElementInteractions: nothing here is done by the press itself
    <div className="v3-found" onMouseDown={(e) => e.preventDefault()}>
      <p className="v3-count" role="status">
        {found.length
          ? t(locale, 'view3d.found', { n: formatNumber(locale, found.length) })
          : t(locale, 'view3d.none')}
      </p>
      <div
        id="v3-found"
        className="v3-rows"
        role="listbox"
        aria-label={t(locale, 'view3d.search')}
        ref={list}
      >
        {found.slice(0, listed).map((b, i) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the field above has the keys (combobox)
          <div
            key={b}
            id={`v3-found-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === row}
            onPointerMove={(e) => {
              if (moved(e) && i !== row) stage.setRow(i);
            }}
            onClick={() => onTake(b)}
          >
            <KindIcon kind={stage.model.x.kind[b] ?? 1} />
            <span className="v3-found-name" title={stage.name(b)}>
              {stage.name(b)}
            </span>
            <span className="v3-found-path">
              {stage
                .path(b)
                .slice(1, -1)
                .map((p) => stage.name(p))
                .join(' / ')}
            </span>
          </div>
        ))}
        {found.length > listed && (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the field above has the keys (combobox)
          <div
            id={`v3-found-${listed}`}
            role="option"
            tabIndex={-1}
            className="is-more"
            aria-selected={row === listed}
            onPointerMove={(e) => {
              if (moved(e) && row !== listed) stage.setRow(listed);
            }}
            onClick={() => stage.listMore()}
          >
            {t(locale, 'view3d.more', { n: formatNumber(locale, found.length - listed) })}
          </div>
        )}
      </div>
    </div>
  );
}

/** A node's kind; the core is the space itself. */
function whatIs(stage: SpaceStage, b: number): MessageKey {
  return b === 0 ? 'view3d.space' : kindKey(stage.model.x.kind[b] ?? 1);
}

function statesOf(stage: SpaceStage, b: number): MessageKey[] {
  const { x } = stage.model;
  const out: MessageKey[] = [];
  const state = x.state[b];
  if (state === STATE.overdue) out.push('view3d.state.overdue');
  if (state === STATE.today) out.push('view3d.state.today');
  if (state === STATE.soon) out.push('view3d.state.soon');
  if (state === STATE.closed) out.push('view3d.state.closed');
  if ((x.flags[b] ?? 0) & FLAG.pause) out.push('view3d.state.paused');
  if ((x.flags[b] ?? 0) & FLAG.key) out.push('view3d.state.key');
  return out;
}

function Card({ stage, locale, body }: { stage: SpaceStage; locale: Locale; body: number }) {
  const { x } = stage.model;
  const cluster = isCluster(x.kind[body] ?? 1);
  const info = useMemo(() => {
    const [outs, ins] = [new Set<number>(), new Set<number>()];
    for (let i = 0; i + 1 < x.edges.length; i += 2) {
      const [a, b] = [x.edges[i] as number, x.edges[i + 1] as number];
      if (a === body) outs.add(b);
      if (b === body) ins.add(a);
    }
    const kinds = new Map<number, number>();
    const key: number[] = [];
    let [tasks, done] = [0, 0];
    if (cluster) {
      const inside = insideOf(stage.scene, body);
      for (let b = 1; b < x.count; b++) {
        if (!inside[b] || b === body) continue;
        const k = x.kind[b] ?? 1;
        kinds.set(k, (kinds.get(k) ?? 0) + 1);
        if ((x.flags[b] ?? 0) & FLAG.key) key.push(b);
        if (k === KIND.task) {
          tasks++;
          if (x.state[b] === STATE.closed) done++;
        }
      }
    }
    return { outs: [...outs], ins: [...ins], kinds, key, tasks, done };
  }, [x, body, cluster, stage]);
  const name = stage.name(body);
  const states = statesOf(stage, body);
  const about = stage.model.about?.get(body);
  const rows: [MessageKey, ReactNode][] = [];
  if (states.length)
    rows.push([
      'view3d.state',
      <span key="s" className="v3-states">
        {states.map((k) => (
          <span key={k} className={`v3-state is-${k.slice(k.lastIndexOf('.') + 1)}`}>
            {t(locale, k)}
          </span>
        ))}
      </span>,
    ]);
  // How much of each kind is in the whole space the legend says already.
  if (info.kinds.size && body !== 0)
    rows.push([
      'map.card.inside',
      <span key="i" className="v3-inside">
        {KINDS.filter((k) => info.kinds.has(k.id)).map((k) => (
          <span key={k.id} title={t(locale, kindKey(k.id))}>
            <KindIcon kind={k.id} />
            {formatNumber(locale, info.kinds.get(k.id) ?? 0)}
          </span>
        ))}
      </span>,
    ]);
  if (info.tasks)
    rows.push([
      'map.card.progress',
      <span key="p" className="v3-progress">
        <span
          className="v3-bar"
          style={{ '--done': info.done / info.tasks } as React.CSSProperties}
        />
        {t(locale, 'view3d.progress', { done: info.done, total: info.tasks })}
      </span>,
    ]);
  const names = (label: MessageKey, list: number[]) => {
    if (list.length)
      rows.push([label, <Names key={label} stage={stage} locale={locale} list={list} />]);
  };
  names('map.card.key', info.key);
  names('map.card.out', info.outs);
  names('map.card.in', info.ins);
  return (
    <section className="v3-card" aria-label={t(locale, 'map.card.label', { name })}>
      <header>
        {body === 0 ? <Glyph name="logo" /> : <KindIcon kind={x.kind[body] ?? 1} />}
        <span className="v3-card-name" title={name}>
          {name}
        </span>
        <span className="v3-card-kind">{t(locale, whatIs(stage, body))}</span>
        <button
          type="button"
          className="v3-icon"
          title={t(locale, 'view3d.release')}
          aria-label={t(locale, 'view3d.release')}
          onClick={() => stage.release()}
        >
          <Icon name="close" />
        </button>
      </header>
      {typeof about === 'string' && <p className="v3-about">{about}</p>}
      {typeof about === 'object' && (
        <ul className="v3-items">
          {about.map((i) => (
            <li key={i.text} className={i.done ? 'is-done' : undefined}>
              <span className="v3-box" aria-hidden="true" />
              <span>{i.text}</span>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <dl>
          {rows.map(([k, v]) => (
            <div key={k}>
              <dt>{t(locale, k)}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <footer className="v3-acts">
        <button
          type="button"
          className="is-default"
          title={t(locale, 'view3d.openKeys')}
          onClick={() => stage.open()}
        >
          {t(locale, 'view3d.open')}
        </button>
        {/* A press has flown to a figure already; a folder is seen whole first, its shelves are nearer. */}
        {cluster && (
          <button
            type="button"
            title={t(locale, 'view3d.approachKeys')}
            onClick={() => stage.approach()}
          >
            {t(locale, 'view3d.approach')}
          </button>
        )}
      </footer>
    </section>
  );
}

/** Names in a card: a press flies to the node; past five — on demand. */
function Names({ stage, locale, list }: { stage: SpaceStage; locale: Locale; list: number[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 5);
  return (
    <span className="v3-links">
      {shown.map((b) => (
        <button key={b} type="button" title={stage.name(b)} onClick={() => stage.choose(b)}>
          <KindIcon kind={stage.model.x.kind[b] ?? 1} />
          <span>{stage.name(b)}</span>
        </button>
      ))}
      {list.length > shown.length && (
        <button type="button" className="is-more" onClick={() => setAll(true)}>
          {t(locale, 'view3d.more', { n: list.length - shown.length })}
        </button>
      )}
    </span>
  );
}

function Controls({ stage, locale }: { stage: SpaceStage; locale: Locale }) {
  const keys: [MessageKey, GlyphName, () => void][] = [
    ['view3d.turnLeft', 'turnLeft', () => stage.turn(-1)],
    ['view3d.turnRight', 'turnRight', () => stage.turn(1)],
    ['view3d.zoomOut', 'minus', () => stage.zoom(-1)],
    ['view3d.zoomIn', 'plus', () => stage.zoom(1)],
    ['view3d.up', 'levelUp', () => stage.up()],
    ['view3d.home', 'house', () => stage.home()],
  ];
  return (
    <div className="v3-controls">
      {keys.map(([k, glyph, act]) => (
        <button key={k} type="button" title={t(locale, k)} aria-label={t(locale, k)} onClick={act}>
          <Glyph name={glyph} />
        </button>
      ))}
    </div>
  );
}

/** The kinds with their figures' icons and counts: a press leaves only that kind bright. */
function Legend({ stage, locale }: { stage: SpaceStage; locale: Locale }) {
  const state = useSyncExternalStore(stage.subscribe, stage.snapshot);
  const { counts, due } = useMemo(() => {
    const counts = new Map<number, number>();
    let due = 0;
    for (let b = 1; b < stage.model.x.count; b++) {
      const k = stage.model.x.kind[b] ?? 1;
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (stage.due(b)) due++;
    }
    return { counts, due };
  }, [stage]);
  if (!counts.size) return null;
  return (
    <fieldset className="v3-legend" aria-label={t(locale, 'view3d.kinds')}>
      {KINDS.filter((k) => counts.has(k.id)).map((k) => (
        <button
          key={k.id}
          type="button"
          aria-pressed={state.kinds.has(k.id)}
          title={t(locale, 'view3d.kindOnly', { name: t(locale, kindKey(k.id)) })}
          onClick={() => stage.toggleKind(k.id)}
        >
          <KindIcon kind={k.id} />
          <LegendText
            name={t(locale, kindKey(k.id))}
            n={formatNumber(locale, counts.get(k.id) ?? 0)}
          />
        </button>
      ))}
      {due > 0 && (
        <button
          type="button"
          aria-pressed={state.due}
          title={t(locale, 'view3d.dueOnly')}
          onClick={() => stage.toggleDue()}
        >
          <Icon name="app-calendar" />
          <LegendText name={t(locale, 'view3d.due')} n={formatNumber(locale, due)} />
        </button>
      )}
    </fieldset>
  );
}

/** As wide in one language as in the other: the longest name of a kind is seven letters in both. */
function LegendText({ name, n }: { name: string; n: string }) {
  return (
    <span className="v3-legend-text" style={{ '--n': n.length } as React.CSSProperties}>
      <span className="v3-legend-name">{name} </span>
      <span className="v3-legend-n">{n}</span>
    </span>
  );
}

function Stats({ stage, locale }: { stage: SpaceStage; locale: Locale }) {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      const f = [...stage.view.frameMs].sort((a, b) => a - b);
      setMs(f[f.length >> 1] ?? 0);
    }, 500);
    return () => window.clearInterval(id);
  }, [stage]);
  return (
    <p className="v3-stats">
      {[
        t(locale, 'nodes.count', { n: stage.model.x.count }),
        t(locale, 'view3d.frame', { ms: formatNumber(locale, ms, 1) }),
      ].join(' · ')}
    </p>
  );
}
