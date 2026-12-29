import type { NodeDetails, NodeKind, TreeItem } from '@strata/backend';
import type { GlyphName } from '@strata/design-tokens';
import { formatNumber, type Locale, type MessageKey, t } from '@strata/i18n';
import { FLAG, insideOf, isCluster, KIND, STATE } from '@strata/view3d';
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon, nodeIcon } from '../../icons/Icon';
import { type DateFormat, formatDate } from '../../prefs';
import { Glyph } from '../../TabBar';
import { dueWord } from '../due';
import type { About } from './about';
import type { Space3D } from './space3d';
import type { SpaceStage } from './stage';
import './space3d.css';

/**
 * The Chrome over the 3D view (08 §6, S12 §9.6): the card of what is chosen,
 * the camera's buttons, the kinds with their counts. The path and the search
 * are the screen's own (06 §10.2, 09 §3). The picture is `SpaceStage`.
 */
export interface Space3dChromeProps {
  view: Space3D;
  locale: Locale;
  date: DateFormat;
  itemOf: (id: string) => TreeItem | undefined;
  person: (id: string) => string | undefined;
  details: (id: string) => Promise<NodeDetails>;
  /** How the node's own content begins; null — it has none to show. */
  about: (item: TreeItem) => Promise<About | null>;
}

const KINDS: readonly { id: number; kind: NodeKind }[] = [
  { id: KIND.network, kind: 'network' },
  { id: KIND.project, kind: 'project' },
  { id: KIND.task, kind: 'task' },
  { id: KIND.note, kind: 'note' },
  { id: KIND.board, kind: 'board' },
  { id: KIND.checklist, kind: 'checklist' },
  { id: KIND.asset, kind: 'asset' },
];
const kindOf = (id: number): NodeKind => KINDS.find((k) => k.id === id)?.kind ?? 'note';
const kindKey = (kind: NodeKind): MessageKey => `kind.${kind}` as MessageKey;

export function Space3dChrome(props: Space3dChromeProps) {
  const { stage, layer } = props.view;
  return stage ? createPortal(<Over {...props} stage={stage} />, layer) : null;
}

type Within = Space3dChromeProps & { stage: SpaceStage };

function Over(props: Within) {
  const { stage, locale } = props;
  const state = useSyncExternalStore(stage.subscribe, stage.snapshot);
  const side = useRef<HTMLDivElement>(null);
  const { chosen } = state;

  useEffect(() => stage.setLocale(locale), [stage, locale]);

  // The picture's middle is that of what the card leaves free.
  useLayoutEffect(() => {
    const el = side.current;
    const wide = el?.parentElement?.clientWidth ?? 0;
    stage.setPanel(chosen >= 0 && el && el.offsetWidth * 2 < wide ? el.offsetWidth + 8 : 0);
  }, [stage, chosen]);

  // Names of the picture keep off the Chrome: its boxes change with what it shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: model/chosen mount or unmount Legend and Card, and locale resizes labels
  useLayoutEffect(() => {
    const root = side.current?.parentElement;
    if (!root) return;
    const tell = () =>
      stage.setChrome(
        [
          ...root.querySelectorAll('.v3-side > *, .v3-legend'),
          // The screen's own path lies over the picture too.
          ...(root.closest('.workspace')?.querySelectorAll('.ws-path') ?? []),
        ].map((el) => el.getBoundingClientRect()),
      );
    const watch = new ResizeObserver(tell);
    for (const el of root.querySelectorAll('.v3-side, .v3-side > *, .v3-legend')) watch.observe(el);
    for (const el of root.closest('.workspace')?.querySelectorAll('.ws-path') ?? []) {
      watch.observe(el);
    }
    tell();
    return () => watch.disconnect();
  }, [stage, stage.model, chosen, locale]);

  // What had the focus may be gone with the card: the picture takes it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: when another node is chosen
  useEffect(() => {
    // A frame later: on its way from one control to the next the focus is on none.
    const id = requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) stage.focus();
    });
    return () => cancelAnimationFrame(id);
  }, [stage, chosen]);

  // A button pressed with the mouse leaves the keys to the picture (06 §1.1); from the keyboard it keeps them.
  useEffect(() => {
    const root = side.current?.parentElement;
    const back = (e: MouseEvent) => {
      if (e.detail > 0 && e.target instanceof Element && e.target.closest('button')) stage.focus();
    };
    root?.addEventListener('click', back);
    return () => root?.removeEventListener('click', back);
  }, [stage]);

  return (
    <>
      <Legend stage={stage} locale={locale} />
      <div className="v3-side" ref={side}>
        {chosen >= 0 && <Card key={stage.model.ids[chosen]} {...props} body={chosen} />}
        <Controls stage={stage} locale={locale} />
      </div>
      <p className="sr-only" role="status">
        {chosen >= 0 && `${stage.name(chosen)}, ${t(locale, whatIs(stage, chosen))}`}
      </p>
    </>
  );
}

/** A node's kind in a word; the core is the space itself. */
function whatIs(stage: SpaceStage, b: number): MessageKey {
  return b === 0 ? 'view3d.space' : kindKey(kindOf(stage.kindOf(b)));
}

/** What the picture knows of a body without asking the core. */
function readBody(stage: SpaceStage, at: number) {
  const { x, real } = stage.model;
  const body = stage.real(at);
  const [outs, ins] = [new Set<number>(), new Set<number>()];
  for (let i = 0; i + 1 < x.edges.length; i += 2) {
    const [a, b] = [x.edges[i] as number, x.edges[i + 1] as number];
    if (a === body) outs.add(b);
    if (b === body) ins.add(a);
  }
  const kinds = new Map<number, number>();
  const key: number[] = [];
  let [tasks, done] = [0, 0];
  if (isCluster(x.kind[body] ?? 1)) {
    const inside = insideOf(stage.scene, body);
    // An appearance is not one node more (05 §5).
    for (let b = 1; b < real; b++) {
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
  // Its other places, wherever it was chosen (05 §5): the folders it stands in.
  const places: number[] = [];
  for (let b = real; b < x.count; b++) if (stage.real(b) === body && b !== at) places.push(b);
  if (body !== at) places.unshift(body);
  return { outs: [...outs], ins: [...ins], kinds, key, tasks, done, places };
}

function Card({
  stage,
  view,
  locale,
  body,
  itemOf,
  person,
  details,
  about,
  date,
}: Within & { body: number }) {
  const { model } = stage;
  const id = model.ids[body] ?? '';
  const item = itemOf(id);
  const kind = kindOf(stage.kindOf(body));
  // biome-ignore lint/correctness/useExhaustiveDependencies: the stage has another model when the space changes
  const info = useMemo(() => readBody(stage, body), [stage, body, model]);
  const name = stage.name(body);
  const [text, setText] = useState<About | null>(null);
  const [who, setWho] = useState<readonly string[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed space may have changed the node
  useEffect(() => {
    if (!item) return;
    let gone = false;
    // What the card tells by itself is there at once; a refusal leaves it at that.
    about(item).then(
      (a) => !gone && setText(a),
      () => undefined,
    );
    details(id).then(
      (d) => !gone && setWho((d.assignees ?? []).flatMap((p) => person(p) ?? [])),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [id, model]);

  const rows: [MessageKey, ReactNode][] = [];
  const state = model.x.state[body];
  if (item?.status) rows.push(['ins.status', t(locale, `status.${item.status}` as MessageKey)]);
  const flags = model.x.flags[body] ?? 0;
  const told = (['key', 'template'] as const).filter((f) => flags & FLAG[f]);
  if (told.length > 0)
    rows.push([
      'view3d.state',
      <span key="s" className="v3-state">
        {told.map((f) => t(locale, `view3d.state.${f}`)).join(', ')}
      </span>,
    ]);
  if (item?.deadline) {
    const day = item.deadline.split('T')[0] ?? item.deadline;
    const word = state === STATE.closed ? null : dueWord(item.deadline, locale);
    const look = state === STATE.overdue ? 'is-overdue' : state === STATE.today ? 'is-today' : '';
    rows.push([
      'ins.deadline',
      <span key="d" className={`v3-due ${look}`}>
        {word ? `${formatDate(day, date)}, ${word}` : formatDate(day, date)}
      </span>,
    ]);
  }
  if (who.length > 0) rows.push(['ins.assignees', who.join(', ')]);
  // How much of each kind is in the whole space the legend says already.
  if (info.kinds.size > 0 && body !== 0)
    rows.push([
      'card.inside',
      <span key="i" className="v3-inside">
        {KINDS.filter((k) => info.kinds.has(k.id)).map((k) => (
          <span key={k.id} title={t(locale, kindKey(k.kind))}>
            <Icon name={nodeIcon(k.kind)} />
            {formatNumber(locale, info.kinds.get(k.id) ?? 0)}
          </span>
        ))}
      </span>,
    ]);
  if (info.tasks > 0)
    rows.push([
      'card.progress',
      <span key="p" className="v3-progress">
        <span
          className="v3-bar"
          style={{ '--done': info.done / info.tasks } as React.CSSProperties}
        />
        {t(locale, 'view3d.progress', { done: info.done, total: info.tasks })}
      </span>,
    ]);
  const names = (label: MessageKey, list: number[], folders = false) => {
    if (list.length === 0) return;
    rows.push([
      label,
      <Names
        key={label}
        view={view}
        stage={stage}
        locale={locale}
        itemOf={itemOf}
        list={list}
        folders={folders}
      />,
    ]);
  };
  names('card.key', info.key);
  names('card.out', info.outs);
  names('card.in', info.ins);
  names('card.also', info.places, true);

  return (
    <section className="v3-card" aria-label={t(locale, 'card.label', { name })}>
      <header>
        {body === 0 ? <Glyph name="logo" /> : <Icon name={nodeIcon(kind, item)} />}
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
      {typeof text === 'string' && <p className="v3-about">{text}</p>}
      {text !== null && typeof text === 'object' && (
        <ul className="v3-items">
          {text.map((i, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a list's lines as they stand, two may read the same
            <li key={k} className={i.done ? 'is-done' : undefined}>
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
          onClick={() => view.act('open')}
        >
          {t(locale, 'view3d.open')}
        </button>
        {/* A press has flown to a figure already; a folder is seen whole first, its shelves are nearer. */}
        {isCluster(model.x.kind[body] ?? 1) && (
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

/** Names in a card: a press flies to the node; past five — on demand. `folders` — bodies named by where they stand. */
function Names({
  view,
  stage,
  locale,
  itemOf,
  list,
  folders,
}: Pick<Within, 'view' | 'stage' | 'locale' | 'itemOf'> & { list: number[]; folders: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 5);
  return (
    <span className="v3-links">
      {shown.map((b) => {
        const told = folders ? Math.max(0, stage.model.x.primaryNet[b] ?? 0) : b;
        return (
          <button key={b} type="button" title={stage.name(told)} onClick={() => view.goBody(b)}>
            {told === 0 ? (
              <Glyph name="logo" />
            ) : (
              <Icon
                name={nodeIcon(kindOf(stage.kindOf(told)), itemOf(stage.model.ids[told] ?? ''))}
              />
            )}
            <span>{stage.name(told)}</span>
          </button>
        );
      })}
      {list.length > shown.length && (
        <button type="button" className="is-more" onClick={() => setAll(true)}>
          {t(locale, 'view3d.more', { n: formatNumber(locale, list.length - shown.length) })}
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
    [
      'view3d.home',
      'house',
      () => {
        stage.release();
        stage.home();
      },
    ],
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

/** The kinds with their icons and counts: a press leaves only that kind bright. */
function Legend({ stage, locale }: { stage: SpaceStage; locale: Locale }) {
  const state = useSyncExternalStore(stage.subscribe, stage.snapshot);
  const { model } = stage;
  const { counts, due } = useMemo(() => {
    const counts = new Map<number, number>();
    let due = 0;
    for (let b = 1; b < model.real; b++) {
      const k = model.x.kind[b] ?? 1;
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (stage.due(b)) due++;
    }
    return { counts, due };
  }, [stage, model]);
  if (counts.size === 0) return null;
  return (
    <fieldset className="v3-legend" aria-label={t(locale, 'view3d.kinds')}>
      {KINDS.filter((k) => counts.has(k.id)).map((k) => (
        <button
          key={k.id}
          type="button"
          aria-pressed={state.kinds.has(k.id)}
          title={t(locale, 'view3d.kindOnly', { name: t(locale, kindKey(k.kind)) })}
          onClick={() => stage.toggleKind(k.id)}
        >
          <Icon name={k.kind === 'asset' ? 'filetype-image' : nodeIcon(k.kind)} />
          <LegendText
            name={t(locale, kindKey(k.kind))}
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
