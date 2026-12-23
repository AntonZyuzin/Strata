import type { LinkTarget, ServerHome } from '@strata/backend';
import { t } from '@strata/i18n';
import { useMemo } from 'react';
import type { Prefs } from '../prefs';
import { Glyph } from '../TabBar';
import { BoardScreen } from './BoardScreen';
import { ServerContext, type ServerScope } from './context';
import { LinkStrip } from './LinkStrip';

/** One board for one without an account (ADR-0018): to look at, with the way to sign in. */
export function GuestShell(props: {
  prefs: Prefs;
  home: ServerHome;
  link: LinkTarget;
  thread?: string | undefined;
  origin: string;
  onSignIn: () => void;
  /** The desktop's way back to the device. */
  onLeave?: (() => void) | undefined;
}) {
  const { home, link, prefs, origin } = props;
  const locale = prefs.locale;
  const thread = useMemo(() => (props.thread ? { id: props.thread } : undefined), [props.thread]);
  const scope = useMemo<ServerScope>(
    () => ({ home, origin, share: () => undefined, copy: null }),
    [home, origin],
  );
  return (
    <ServerContext.Provider value={scope}>
      <div className="app">
        <nav className="tabbar srv-guest-bar" aria-label={t(locale, 'tabs.label')}>
          <span className="tabbar-logo">
            <Glyph name="logo" />
            <span>{t(locale, 'app.title')}</span>
          </span>
          <h1 className="srv-guest-name" title={link.name}>
            {link.name}
          </h1>
          <span className="srv-guest-note">{t(locale, 'boardTab.guest')}</span>
          {props.onLeave ? (
            <button type="button" className="srv-guest-back" onClick={props.onLeave}>
              {t(locale, 'servers.back')}
            </button>
          ) : null}
          <button type="button" className="is-default srv-guest-in" onClick={props.onSignIn}>
            {t(locale, 'boardTab.signIn')}
          </button>
        </nav>
        <LinkStrip locale={locale} line={home.line} />
        <div className="app-body">
          <BoardScreen
            locale={locale}
            space={link.space}
            board={link.id}
            thread={thread}
            gone="link"
          />
        </div>
      </div>
    </ServerContext.Provider>
  );
}
