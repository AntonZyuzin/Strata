import { type HomeBackend, pageCarrier, type ServerDesk } from '@strata/backend';
import { type Profile, SCENARIO_IDS, type ScenarioId } from '@strata/bench/report';
import { detectLocale, type Locale, t } from '@strata/i18n';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BenchWindow } from './BenchWindow';
import { type BuildInfo, closeAppWindow, loadBuildInfo, openHome, openServers } from './backend';
import { CreditsWindow } from './CreditsWindow';
import { EngravingWindow } from './EngravingWindow';
import { errorText } from './errors';
import { FontsWindow } from './FontsWindow';
import { LocaleSwitch } from './LocaleSwitch';
import { loadPixelPrefs, type PixelPrefs, setPixelPrefs } from './pixel';
import { loadPrefs, type Prefs, savePrefs } from './prefs';
import { Prototype } from './proto/Prototype';
import { useReadable } from './readable';
import { Shell } from './Shell';
import type { ServerPlace } from './server/DeviceServers';
import { onServer } from './server/page';
import { ServerGate } from './server/ServerGate';

/** Spike S12's 3D view prototype: its own chunk, the star map's path untouched. */
const View3dProto = lazy(() =>
  import('./proto/view3d/View3dProto').then((m) => ({ default: m.View3dProto })),
);

/** `?bench` opens the benchmark at start; `?bench=quick` is the e2e profile; `?only=` picks scenarios. */
function benchFromUrl(): Profile | null {
  const v = new URLSearchParams(window.location.search).get('bench');
  if (v === null) return null;
  return v === 'quick' ? 'quick' : 'full';
}

function onlyFromUrl(): ScenarioId[] | undefined {
  const v = new URLSearchParams(window.location.search).get('only');
  if (!v) return undefined;
  const ids = v.split(',').filter((id): id is ScenarioId => SCENARIO_IDS.some((s) => s === id));
  return ids.length > 0 ? ids : undefined;
}

type Screen =
  | 'home'
  | 'workspace'
  | 'about'
  | 'proto'
  | 'view3d'
  | 'bench'
  | 'fonts'
  | 'engraving'
  | 'credits';

/**
 * The app opens on the home screen (✅ Q-16-12). `?about`, `?proto`, `?bench`,
 * `?fonts`, `?engraving` and `?credits` open another screen at start (e2e and
 * quick checks).
 */
function screenFromUrl(): Screen {
  const q = new URLSearchParams(window.location.search);
  if (q.has('about') || q.has('core')) return 'about';
  if (q.has('proto') && q.has('view3d')) return 'view3d';
  if (q.has('proto')) return 'proto';
  if (q.has('bench')) return 'bench';
  if (q.has('fonts')) return 'fonts';
  if (q.has('engraving')) return 'engraving';
  if (q.has('credits')) return 'credits';
  return 'home';
}

export function App() {
  // The language and how dates read: the device's settings (✅ Q-06-23), kept between launches.
  const [prefs, setPrefsState] = useState<Prefs>(() =>
    loadPrefs(detectLocale(navigator.languages)),
  );
  const locale = prefs.locale;
  const setPrefs = (p: Prefs) => {
    savePrefs(p);
    setPrefsState(p);
  };
  const setLocale = (l: Locale) => setPrefs({ ...prefs, locale: l });
  // `undefined` while loading; `null` in a browser without the core.
  const [info, setInfo] = useState<BuildInfo | null | undefined>(undefined);
  const core = info?.core ?? null;
  const [open, setOpen] = useState(true);
  const [screen, setScreen] = useState<Screen>(screenFromUrl);
  const [bench, setBench] = useState<Profile>(() => benchFromUrl() ?? 'full');
  const [pixel, setPixel] = useState<PixelPrefs>(loadPixelPrefs);
  const [home, setHome] = useState<HomeBackend | null>(null);
  const [homeError, setHomeError] = useState<unknown>(null);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // The readable mode (07 §11.4): its fonts are in before the screens' own
  // effects read them — the canvas sizes its labels by the Chrome's type.
  const readable = useReadable(prefs.readable);
  useLayoutEffect(() => setPixelPrefs(loadPixelPrefs(), readable), [readable]);

  useEffect(() => {
    loadBuildInfo().then(setInfo);
  }, []);

  // The core of the home screen and the workspaces, once it is needed.
  // A page a server gave shows the server's workspaces (11 §6, ADR-0018).
  const served = useMemo(onServer, []);
  const carrier = useMemo(() => (served ? pageCarrier(location.origin) : null), [served]);
  // The desktop: the device, or one of the servers it knows (11 §7.5).
  const [desk, setDesk] = useState<ServerDesk | null>(null);
  useEffect(() => {
    if (!served) void openServers().then(setDesk, () => undefined);
  }, [served]);
  const [visit, setVisit] = useState<{ n: number; to: ServerPlace } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const goTo = useCallback((to: ServerPlace) => {
    setNote(null);
    setStarting(false);
    setVisit((v) => ({ n: (v?.n ?? 0) + 1, to }));
  }, []);
  const way = useMemo(
    () => (visit && desk ? desk.carrier(visit.to.origin, visit.to.account?.id ?? null) : null),
    [visit, desk],
  );
  const needsHome = screen === 'home' && !served;
  useEffect(() => {
    if (!needsHome || home) return;
    openHome().then(setHome, setHomeError);
  }, [needsHome, home]);

  const close = async () => {
    if (!(await closeAppWindow())) setOpen(false);
  };

  // The benchmark's `import` scenario imports with the home's backend: the
  // one open, or one opened then and kept (one listener of `import` events).
  const homeRef = useRef(home);
  homeRef.current = home;
  const homeOf = useCallback(async () => {
    const open = homeRef.current ?? (await openHome());
    homeRef.current = open;
    setHome(open);
    return open;
  }, []);

  if (!open) {
    return (
      <main className="scene">
        <button type="button" onClick={() => setOpen(true)}>
          {t(locale, 'window.reopen')}
        </button>
      </main>
    );
  }

  if (screen === 'home' && carrier) {
    return (
      <ServerGate
        prefs={prefs}
        onPrefs={setPrefs}
        carrier={carrier}
        origin={location.origin}
        onAbout={() => setScreen('about')}
      />
    );
  }

  if (screen === 'home' && desk && visit && way) {
    const { origin, account, place } = visit.to;
    return (
      <ServerGate
        key={visit.n}
        prefs={prefs}
        onPrefs={setPrefs}
        carrier={way}
        origin={origin}
        place={place}
        device={{
          desk,
          account,
          onLeave: (said) => {
            setNote(said ?? null);
            setVisit(null);
          },
          onAccount: (a) => goTo({ origin, account: a }),
        }}
        onAbout={() => setScreen('about')}
      />
    );
  }

  if (screen === 'home') {
    if (!home) {
      return (
        <main className="scene">
          <p className="home-loading" role={homeError ? 'alert' : undefined}>
            {homeError
              ? t(locale, 'home.error', { message: errorText(locale, homeError) })
              : t(locale, 'ws.loading')}
          </p>
        </main>
      );
    }
    return (
      <Shell
        prefs={prefs}
        onPrefs={setPrefs}
        home={home}
        onAbout={() => setScreen('about')}
        updates={info?.updates === true}
        desk={desk}
        onServer={goTo}
        note={note}
        starting={starting}
      />
    );
  }

  if (screen === 'view3d') {
    return (
      <Suspense fallback={null}>
        <View3dProto locale={locale} />
      </Suspense>
    );
  }

  if (screen === 'proto') {
    return <Prototype locale={locale} onLocale={setLocale} onClose={() => setScreen('about')} />;
  }

  if (screen === 'bench') {
    return (
      <main className="scene">
        <BenchWindow
          locale={locale}
          app={info ?? { core: null, shell: 'web' }}
          profile={bench}
          only={onlyFromUrl()}
          autorun={info !== undefined && new URLSearchParams(window.location.search).has('autorun')}
          prefs={prefs}
          home={homeOf}
          onBack={() => setScreen('about')}
        />
      </main>
    );
  }

  if (screen === 'fonts') {
    return (
      <main className="scene">
        <FontsWindow
          locale={locale}
          onLocale={setLocale}
          prefs={pixel}
          onPrefs={setPixel}
          onBack={() => setScreen('about')}
        />
      </main>
    );
  }

  if (screen === 'engraving') {
    return (
      <main className="scene">
        <EngravingWindow locale={locale} onBack={() => setScreen('about')} />
      </main>
    );
  }

  if (screen === 'credits') {
    return (
      <main className="scene">
        <CreditsWindow locale={locale} onBack={() => setScreen('about')} />
      </main>
    );
  }

  return (
    <main className="scene">
      <section className="window" aria-labelledby="about-title">
        <header className="window-title">
          <h1 id="about-title">{t(locale, 'app.title')}</h1>
          <button
            type="button"
            className="window-close"
            aria-label={t(locale, 'window.close')}
            title={t(locale, 'window.close')}
            onClick={close}
          >
            ×
          </button>
        </header>
        <div className="window-body">
          <p className="tagline" title={t(locale, 'app.tagline')}>
            {t(locale, 'app.tagline')}
          </p>
          <p className="stage" title={t(locale, 'app.stage')}>
            {t(locale, 'app.stage')}
          </p>
          <dl>
            <dt>{t(locale, 'about.core')}</dt>
            <dd title={core ?? undefined}>{core ?? t(locale, 'about.web')}</dd>
            <dt>{t(locale, 'about.language')}</dt>
            <dd>
              <LocaleSwitch
                locale={locale}
                onChange={setLocale}
                label={t(locale, 'about.language')}
              />
            </dd>
          </dl>
          <div className="about-actions">
            <button
              type="button"
              title={t(locale, 'ws.homeHint')}
              onClick={() => setScreen('home')}
            >
              {t(locale, 'ws.home')}
            </button>
            <button
              type="button"
              title={t(locale, 'proto.open')}
              onClick={() => setScreen('proto')}
            >
              {t(locale, 'proto.open')}
            </button>
            <button
              type="button"
              title={t(locale, 'fonts.open')}
              onClick={() => setScreen('fonts')}
            >
              {t(locale, 'fonts.open')}
            </button>
            <button
              type="button"
              title={t(locale, 'bench.open')}
              onClick={() => {
                setBench('full');
                setScreen('bench');
              }}
            >
              {t(locale, 'bench.open')}
            </button>
            <button
              type="button"
              title={t(locale, 'engraving.open')}
              onClick={() => setScreen('engraving')}
            >
              {t(locale, 'engraving.open')}
            </button>
            <button
              type="button"
              title={t(locale, 'credits.open')}
              onClick={() => setScreen('credits')}
            >
              {t(locale, 'credits.open')}
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
