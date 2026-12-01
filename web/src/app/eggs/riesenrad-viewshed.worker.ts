import { computeViewshed, type ViewshedInput } from './riesenrad-viewshed';

addEventListener('message', ({ data }: MessageEvent<ViewshedInput>) => {
  postMessage(computeViewshed(data));
});
