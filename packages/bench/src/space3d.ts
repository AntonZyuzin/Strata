import { palette } from '@strata/design-tokens';
import { rgb, ShelfView, shelfScene, syntheticExtract } from '@strata/view3d';
import { type FrameReport, runFrames } from './frame-loop';
import { type Summary, summarize } from './stats';

/**
 * `map-orbit` (14 §17, NFR-12, NFR-15): the 3D view, «Стан» (ADR-0020), of a
 * synthetic space of 20 000 nodes and 30 000 wires (14 §1.3, W-sets). The
 * camera goes once round it and dives through it: from the whole ring of
 * bookcases to among them and back.
 */
export interface Space3dScenario {
  nodes: number;
  wires: number;
  warmupMs: number;
  runMs: number;
  runs: number;
  vsyncMs: number;
  stallMs?: number | undefined;
  /** Frames of `gpuSyncMs`: 120 in the full run, a few in CI. */
  gpuFrames: number;
}

export interface Space3dResult extends FrameReport {
  nodes: number;
  wires: number;
  /** Draw calls per frame (08 §8.1). */
  drawCalls: Summary;
  /** `M` → first frame without the core's answer (NFR-15): the shelves, the scene, the frame, the GPU's work. */
  firstFrameMs: number;
  /**
   * Frame time with the GPU's work, over 120 frames of the same path after the
   * runs: each frame waits for the GPU (a 1-pixel read). Independent of vsync
   * and of a browser that throttles its frame rate; an upper bound, as the wait
   * stalls the pipeline.
   */
  gpuSyncMs: Summary;
  setupMs: number;
  renderer: string;
}

export async function runSpace3dScenario(
  stage: HTMLElement,
  sc: Space3dScenario,
): Promise<Space3dResult> {
  const t0 = performance.now();
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'display:block';
  stage.replaceChildren(canvas);
  let lost = false;
  canvas.addEventListener('webglcontextlost', () => {
    lost = true;
  });
  const x = syntheticExtract({ nodes: sc.nodes, edges: sc.wires, seed: 7 });
  const names = Array.from({ length: x.count }, (_, b) => `N${b}`);
  const s = performance.now();
  const view = new ShelfView(canvas, {
    bg: rgb(palette.ink850),
    ink: rgb(palette.ink1000),
    pick: rgb(palette.lime400),
    hover: rgb(palette.paper),
  });
  try {
    const scene = shelfScene({ x, names });
    view.setScene(scene);
    const rect = stage.getBoundingClientRect();
    view.resize(rect.width, rect.height, window.devicePixelRatio);
    const place = (p: number) => {
      // Once round; the distance dips from the whole ring to a fifth of it and back.
      const far = 0.5 + 0.5 * Math.cos(2 * Math.PI * p);
      view.cam.fly(
        {
          yaw: 2 * Math.PI * p,
          pitch: 0.2 + 0.45 * far,
          dist: (scene.radius + scene.height) * (0.4 + 1.8 * far),
          x: 0,
          y: scene.height / 3,
          z: 0,
          front: 0,
          slide: 0,
        },
        0,
      );
    };
    place(0);
    view.frame();
    view.finish();
    const firstFrameMs = performance.now() - s;
    const setupMs = performance.now() - t0;

    const { info } = view.renderer;
    info.autoReset = false;
    const drawCalls: number[] = [];
    const report = await runFrames(sc, (p, timed) => {
      info.reset();
      place(p);
      view.frame();
      if (timed) drawCalls.push(info.render.calls);
    });
    const gpuSync: number[] = [];
    for (let f = 0; f < sc.gpuFrames; f++) {
      place(f / sc.gpuFrames);
      const at = performance.now();
      view.frame();
      view.finish();
      gpuSync.push(performance.now() - at);
    }
    if (lost) throw new Error('WebGL context was lost during the run; its numbers are void');
    const gl = view.renderer.getContext();
    const card = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      ...report,
      nodes: sc.nodes,
      wires: sc.wires,
      drawCalls: summarize(drawCalls),
      firstFrameMs: Math.round(firstFrameMs),
      gpuSyncMs: summarize(gpuSync),
      setupMs: Math.round(setupMs),
      renderer: `three.js WebGL2${card ? `, ${String(gl.getParameter(card.UNMASKED_RENDERER_WEBGL))}` : ''}`,
    };
  } finally {
    view.destroy();
    canvas.remove();
  }
}
