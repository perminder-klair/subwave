// Focus mode's stage: the scene full-bleed, the station's weather over it,
// and the now-playing card and the DJ's caption drawn on the same grid. The
// skin paints it into the scene pane's rect on the one canvas; the drawing
// is aria-hidden there, and the skin keeps the same facts in the
// accessibility tree as text.

import { fitBanner } from './term/banner';
import { Grid } from './term/grid';
import type { Signal } from './term/signal';
import { drawWeather, sceneById, type SceneDraw, type SceneId, type Weather } from './scenes';
import { bannerRows, cardHeight, cardWidth, drawCaption, drawNowPlaying, type Caption, type StageInfo } from './focus';

/** Characters a second the caption types at — a little ahead of speech. */
const CAPTION_CPS = 30;
/** Below this many columns the stage stacks instead of overlaying. */
const NARROW_COLS = 100;

export interface StageInput {
  sceneId: SceneId;
  weather: Weather;
  info: StageInfo;
  caption: Caption | null;
  sig: Signal;
  calm: boolean;
  fontFamily: string;
  /** A cell's width over its height. */
  aspect: number;
}

/** A stage that keeps its built scene and caption between frames. */
export function createStage(): (g: Grid, t: number, input: StageInput) => void {
  let built: { key: string; draw: SceneDraw; sky: Grid | null } | null = null;
  let typed: { text: string; at: number } | null = null;

  return (g, t, { sceneId, weather, info, caption, sig, calm, fontFamily, aspect }) => {
    const scene = sceneById(sceneId);
    // A narrow stage stacks like the panes do: the scene above, the card
    // across the full width below it, rather than the card over the scene's
    // focal point.
    const narrow = g.cols < NARROW_COLS;
    const title = info.title.toUpperCase();
    const cardInner = (narrow ? g.cols - 4 : cardWidth(g.cols)) - 4;
    const banner = title ? fitBanner(title, fontFamily, aspect, cardInner, bannerRows(g.rows)) : null;
    const sceneRows = narrow ? Math.max(4, g.rows - cardHeight(info, banner) - 1) : g.rows;

    const key = `${sceneId}:${g.cols}x${sceneRows}:${aspect.toFixed(3)}`;
    if (built?.key !== key) {
      built = {
        key,
        draw: scene.build(g.cols, sceneRows, aspect),
        sky: sceneRows < g.rows ? new Grid(g.cols, sceneRows) : null,
      };
    }
    const frame = { t, sig, weather };
    const { draw, sky } = built;
    const into = sky ?? g;
    if (sky) sky.clear();
    draw(into, frame);
    drawWeather(into, frame, scene.ownWeather);
    if (sky) g.blit(sky, 0, 0);

    const top = drawNowPlaying(g, info, banner, sig, narrow);
    if (caption) {
      if (typed?.text !== caption.text) typed = { text: caption.text, at: t };
      drawCaption(g, caption, calm ? Infinity : (t - typed.at) * CAPTION_CPS, top);
    }
  };
}
