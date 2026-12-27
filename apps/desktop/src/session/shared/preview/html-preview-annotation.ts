import type { BrowserAnnotationQuery } from '../browser-annotation';

export type HtmlPreviewAnnotationRequest = {
  windowName: string;
  frameName: string;
  url: string;
  query: BrowserAnnotationQuery;
  bounds: { x: number; y: number; width: number; height: number };
  capture: boolean;
};

export const PREVIEW_ANNOTATION_SPACE_RELEASE = 'gugu-preview-annotation-space-release';
