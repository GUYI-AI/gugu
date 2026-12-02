import { createContext, useCallback, useContext, useSyncExternalStore, type ImgHTMLAttributes, type RefObject } from 'react';

export type PreparedPicture = { width: number; height: number; pixels?: ImageBitmap };
export type PictureSource = { current: PreparedPicture | 'preparing' | null; ready: Promise<PreparedPicture | null> };
export const LocalPictures = createContext<(src: string) => PictureSource | undefined>(() => undefined);

export function useLocalPicture(src?: string | null) {
  const source = useContext(LocalPictures)(src ?? '');
  const subscribe = useCallback((update: () => void) => {
    let active = true;
    if (source?.current === 'preparing') void source.ready.then(() => { if (active) update(); });
    return () => { active = false; };
  }, [source]);
  return useSyncExternalStore(subscribe, () => source?.current ?? null, () => null);
}

type Surface = HTMLImageElement | HTMLCanvasElement;
type Props = Pick<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'alt' | 'className' | 'style' | 'decoding' | 'draggable'> & {
  picture?: PreparedPicture | null;
  imageRef?: RefObject<Surface | null>;
};

/** Encoded images keep native playback. Already decoded still pixels can be drawn at mount without another URL load. */
export function PreparedImage({ picture, imageRef, src, alt, decoding, ...props }: Props) {
  const pixels = picture?.pixels;
  const mount = useCallback((node: Surface | null) => {
    if (imageRef) imageRef.current = node;
    if (node?.tagName === 'CANVAS' && pixels) {
      const context = (node as HTMLCanvasElement).getContext('2d');
      if (!context) throw new Error('Could not paint the image');
      context.globalCompositeOperation = 'copy';
      context.drawImage(pixels, 0, 0);
    }
  }, [imageRef, pixels]);
  return pixels
    ? <canvas {...props} ref={mount} width={pixels.width} height={pixels.height} data-original-width={picture.width} data-original-height={picture.height} role="img" aria-label={alt}/>
    : <img {...props} ref={mount} src={src} alt={alt} decoding={decoding}/>;
}
