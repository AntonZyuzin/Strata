import { type Locale, t } from '@strata/i18n';
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  DockEdge,
  dockRoom,
  frameStyle,
  type ModeStep,
  modeProps,
  settleIn,
  useWindowFrame,
  type WindowMode,
  WindowTitle,
} from './ContentWindow';
import { type PictureKeys, PictureView } from './PictureView';

/** pdf.js only for a PDF the WebView cannot show itself (ADR-0013). */
const PdfView = lazy(() => import('./PdfView').then((m) => ({ default: m.PdfView })));

/**
 * The WebView shows a PDF in a frame itself (WebView2, WKWebView); where it
 * cannot — WebKitGTK, a browser without the viewer — pdf.js draws it (☑ Q-06-24).
 */
export function ownPdfViewer(): boolean {
  return navigator.pdfViewerEnabled === true;
}

/** What the viewer shows: an asset's types with a picture or a player (05 §4.4). */
export type Viewable = 'image' | 'video' | 'audio' | 'pdf';

export function viewable(type: string): type is Viewable {
  return type === 'image' || type === 'video' || type === 'audio' || type === 'pdf';
}

/**
 * An asset's viewer (06 §13.1, §13.4): a retro window beside its bubble — a
 * picture to its size within the canvas, a video or sound with its player, a
 * PDF at the board's size, in the WebView's own viewer or drawn by pdf.js. The panel keeps the
 * small preview; this is the large one. Opened, it has the keys, and the
 * canvas's are off while the focus is inside; `Esc` is the window's —
 * `onEscape` — and × closes it.
 */
export function AssetWindow(props: {
  locale: Locale;
  name: string;
  type: Viewable;
  /** The file as an object URL, typed; null while it loads. */
  url: string | null;
  /** The file itself, for pdf.js; null while it loads. */
  file: Blob | null;
  /** Screen point of the bubble's side and which side the window opens on. */
  at: { x: number; y: number; side: 'left' | 'right' };
  /** Beside its bubble, docked right or over the canvas (06 §2.2). */
  mode?: WindowMode | undefined;
  /** The dock's width, CSS px; none — 40 % of the canvas. */
  dock?: number | null | undefined;
  /** ▭ and □; none — the window stays where it opened (the prototype's). */
  onMode?: ((step: ModeStep) => void) | undefined;
  /** ◎: to the bubble on the canvas. */
  onLocate?: (() => void) | undefined;
  onDock?: ((width: number) => void) | undefined;
  /** The properties panel is open: a floating window stays left of it. */
  panel?: boolean | undefined;
  /** Whose frame by hand it keeps on this device (05 §13); none — no frame kept. */
  frameKey?: string | undefined;
  /** The focus came in or went out: inside, the canvas's keys are off. */
  onFocus: (inside: boolean) => void;
  onEscape: () => void;
  onClose: () => void;
}) {
  const { locale, type, url, file } = props;
  const [own] = useState(ownPdfViewer);
  const title = props.name || t(locale, 'note.untitled');
  const ref = useRef<HTMLElement>(null);
  // Opened, the keys are the viewer's, as a note's editor has them (06 §1.1).
  useEffect(() => ref.current?.focus(), []);
  const picture = useRef<PictureKeys | null>(null);
  /** Where it settled once its content had a size: inside the free canvas. */
  const [place, setPlace] = useState<{ left: number; top: number; max: number } | null>(null);
  // The canvas runs under «Ноды» and the panel: the window stays between them.
  const beside = props.at;
  const settle = useCallback(() => {
    if (type === 'pdf') return;
    const at = settleIn(ref.current, beside);
    if (at) setPlace(at);
  }, [type, beside]);
  // Before the first paint and again when the content's size changed it;
  // docked or over the canvas, the window has no place of its own.
  const floating = (props.mode ?? 'float') === 'float';
  useLayoutEffect(() => {
    if (place === null && floating) settle();
  }, [place, settle, floating]);
  // Floating again, or the panel came or went: placed anew beside the bubble.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `panel` — the room changed
  useLayoutEffect(() => {
    if (floating) setPlace(null);
  }, [floating, props.panel]);
  // Moved or sized by hand, it keeps that frame (06 §2.2).
  const { frame, onTitleGrab, grips } = useWindowFrame(ref, props.frameKey, floating);
  // A PDF takes the board's share of the canvas, not a place beside the bubble.
  const style: CSSProperties | undefined = frame
    ? frameStyle(frame)
    : type === 'pdf'
      ? undefined
      : place
        ? { left: place.left, top: place.top, maxWidth: place.max }
        : props.at.side === 'right'
          ? { left: props.at.x, top: props.at.y }
          : { right: `calc(100% - ${props.at.x}px)`, top: props.at.y };
  return (
    <section
      ref={ref}
      className="window asset-window"
      data-type={type}
      data-framed={frame ? true : undefined}
      {...modeProps(props.mode ?? 'float', props.dock ?? null, style)}
      aria-label={t(locale, 'asset.label', { name: title })}
      // A click inside takes the focus here, so Esc is the window's, not the canvas's.
      tabIndex={-1}
      // From the title's buttons too (06 §13.1).
      data-keys="Escape"
      onFocusCapture={() => props.onFocus(true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) props.onFocus(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.stopPropagation();
          props.onEscape();
          return;
        }
        // `=` / `-` / `0` zoom the picture (06 §13.4); the canvas's keys are off here.
        if (picture.current?.key(e)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <WindowTitle
        locale={locale}
        title={title}
        mode={props.mode ?? 'float'}
        onMode={props.onMode}
        onLocate={props.onLocate}
        closeLabel={t(locale, 'asset.close')}
        onClose={props.onClose}
        onGrab={onTitleGrab}
      />
      {grips}
      {props.mode === 'pinned' && props.onDock ? (
        <DockEdge
          locale={locale}
          width={() => ref.current?.offsetWidth ?? 0}
          room={() => dockRoom(ref.current)}
          onWidth={props.onDock}
        />
      ) : null}
      <div className="asset-body">
        {/* Placed again once the picture or the video knows its size. */}
        {url && type === 'image' ? (
          <PictureView url={url} alt={title} keys={picture} onLoad={() => setPlace(null)} />
        ) : null}
        {url && type === 'video' ? (
          // biome-ignore lint/a11y/useMediaCaption: the user's own file has no captions
          <video
            className="asset-video"
            src={url}
            controls
            onLoadedMetadata={() => setPlace(null)}
          />
        ) : null}
        {url && type === 'audio' ? (
          // biome-ignore lint/a11y/useMediaCaption: the user's own file has no captions
          <audio src={url} controls />
        ) : null}
        {url && type === 'pdf' && own ? <iframe src={url} title={title} /> : null}
        {file && type === 'pdf' && !own ? (
          <Suspense fallback={null}>
            <PdfView locale={locale} title={title} file={file} />
          </Suspense>
        ) : null}
      </div>
    </section>
  );
}
