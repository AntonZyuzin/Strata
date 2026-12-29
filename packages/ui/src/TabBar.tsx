import { type GlyphName, glyphUrl } from '@strata/design-tokens';
import { type Locale, t } from '@strata/i18n';
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useRef } from 'react';
import { Icon, type IconName } from './icons/Icon';
import { displayKey } from './workspace/help';

/**
 * The app's bar, a retro browser's (✅ Q-16-12): the logo goes home, two
 * icon tools — import and export — then the tabs of open workspaces and «+»
 * right after the last tab. The tools sit on a raised strip, the tabs on the
 * darker ground below it, so the two never read as one row of buttons.
 */

export interface Tab {
  id: string;
  name: string;
  /** A workspace's folder, unless told otherwise: a board of a server on its own. */
  icon?: IconName;
}

/** A 1-bit glyph of 07 §6.2 in the current text colour. */
export function Glyph(props: { name: GlyphName }) {
  return (
    <span
      className="kind-icon"
      style={{ '--glyph': glyphUrl(props.name) } as CSSProperties}
      aria-hidden="true"
    />
  );
}

/** A square button with an icon; its name is the tooltip and the accessible name. */
export function IconButton(props: {
  icon: IconName;
  label: string;
  /** The tooltip, when it says more than the label. */
  title?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  /** A toggle: shown pressed, said pressed. */
  pressed?: boolean | undefined;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={['icon-button', props.className].filter(Boolean).join(' ')}
      aria-label={props.label}
      aria-pressed={props.pressed}
      title={props.title ?? props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} />
      {props.children}
    </button>
  );
}

export function TabBar(props: {
  locale: Locale;
  tabs: Tab[];
  /** The open workspace; null on the home screen. */
  active: string | null;
  onHome: () => void;
  /** Absent for one who may not make workspaces on a server. */
  onImport: (() => void) | undefined;
  /** Absent on the home screen: there a card exports itself. */
  onExport: (() => void) | undefined;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** «+»; absent for one who may not make workspaces on a server. */
  onNew: (() => void) | undefined;
  /**
   * Undo and redo of the open workspace, back and forward over its places
   * (09 §6.1), its 3D view; absent on the home screen. A board on its own
   * has undo and redo only.
   */
  undo:
    | {
        canUndo: boolean;
        canRedo: boolean;
        step: string;
        map?: boolean;
        canBack?: boolean;
        canForward?: boolean;
      }
    | undefined;
  onUndo: () => void;
  onRedo: () => void;
  onBack: () => void;
  onForward: () => void;
  onMap: () => void;
  /** «Настройки» (✅ Q-06-23): the gear's window is open. */
  settings: boolean;
  onSettings: () => void;
  /** Before the gear: who is signed in on a server. */
  end?: ReactNode;
}) {
  const { settings } = props;
  const { locale, active } = props;
  const strip = useRef<HTMLDivElement>(null);
  // More tabs than there is room for: the one in front is seen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: as another comes to the front, or its neighbours go
  useEffect(() => {
    strip.current
      ?.querySelector('.tab.is-active')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, props.tabs.length]);
  return (
    <nav className="tabbar" aria-label={t(locale, 'tabs.label')}>
      <button
        type="button"
        className="tabbar-logo"
        aria-label={t(locale, 'ws.home')}
        title={t(locale, 'ws.homeHint')}
        aria-current={active === null ? 'page' : undefined}
        onClick={props.onHome}
      >
        <Glyph name="logo" />
        <span aria-hidden="true">{t(locale, 'app.title')}</span>
      </button>
      <div className="tabbar-tools">
        <IconButton
          icon="import"
          label={t(locale, 'home.importHint')}
          disabled={!props.onImport}
          onClick={() => props.onImport?.()}
        />
        <IconButton
          icon="export"
          label={t(locale, 'home.exportHint')}
          disabled={!props.onExport}
          onClick={() => props.onExport?.()}
        />
        <span className="tabbar-gap" aria-hidden="true" />
        <IconButton
          icon="back"
          label={displayKey(t(locale, 'nav.back'))}
          disabled={!props.undo?.canBack}
          onClick={props.onBack}
        />
        <IconButton
          icon="forward"
          label={displayKey(t(locale, 'nav.forward'))}
          disabled={!props.undo?.canForward}
          onClick={props.onForward}
        />
        <span className="tabbar-gap" aria-hidden="true" />
        <IconButton
          icon="undo"
          label={props.undo?.canUndo ? props.undo.step : t(locale, 'proto.undo')}
          disabled={!props.undo?.canUndo}
          onClick={props.onUndo}
        />
        <IconButton
          icon="redo"
          label={t(locale, 'proto.redo')}
          disabled={!props.undo?.canRedo}
          onClick={props.onRedo}
        />
        <span className="tabbar-gap" aria-hidden="true" />
        <IconButton
          icon="space3d"
          className={props.undo?.map ? 'is-pressed' : undefined}
          label={t(locale, 'proto.view.hint')}
          pressed={props.undo?.map ?? false}
          disabled={props.undo?.map === undefined}
          onClick={props.onMap}
        />
      </div>
      <div
        ref={strip}
        className="tabbar-tabs"
        role="tablist"
        aria-label={t(locale, 'tabs.label')}
        // A plain wheel turns them too.
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {props.tabs.map((tab) => (
          <div key={tab.id} className={tab.id === active ? 'tab is-active' : 'tab'}>
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === active}
              className="tab-name"
              title={tab.name}
              onClick={() => props.onSelect(tab.id)}
            >
              <Icon name={tab.icon ?? 'network'} />
              <span className="tab-label">{tab.name}</span>
            </button>
            <IconButton
              icon="close"
              className="tab-close"
              label={t(locale, 'tabs.close', { name: tab.name })}
              onClick={() => props.onClose(tab.id)}
            />
          </div>
        ))}
        {props.onNew ? (
          <IconButton
            icon="plus"
            className="tab-new"
            label={t(locale, 'home.new')}
            onClick={props.onNew}
          />
        ) : null}
      </div>
      {props.end}
      <IconButton
        icon="settings"
        className="tabbar-settings"
        label={t(locale, 'settings.title')}
        pressed={settings}
        onClick={props.onSettings}
      />
    </nav>
  );
}
