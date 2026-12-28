/**
 * pictures — a paragraph of pictures on the agent's computer, drawn where the reply names them (`data-gg-picture`).
 *
 * A picture is read once it comes near the view. Its box is held at one height until then, and the block is measured
 * again at the real one (`report`), which is kept: the next time the block mounts it opens at the right height. A file
 * that cannot be read or decoded is the chip it would otherwise be, which still opens the file.
 *
 * A reply's rows are built again when its turn ends. The pictures already on screen move into the new row as they are:
 * reading them again would leave the reader a blank box for as long as the read takes.
 */
import { HTML_RENDER_NEAR_MARGIN } from '@session-chat/core/html-render/page';

/** A drawn picture and the address it holds; null for one that could not be drawn. */
type Drawn = { image: HTMLImageElement; url: string } | null;

/** The pictures of rows taken down in this task. What no new row takes over is released right after. */
const leaving = new Set<{ key: string; pictures: Drawn[] }>();
const release = (pictures: readonly (Drawn | undefined)[]) => pictures.forEach((picture) => picture && URL.revokeObjectURL(picture.url));

/**
 * One message's paragraph of these files: the drawn pictures and their height are kept under it. A later message can
 * show the same path at another size. The message, not the block: a block's number is another once the whole reply is
 * parsed.
 */
export const pictureKey = (blockId: string, source: string) => `${blockId.slice(0, blockId.lastIndexOf('#'))} ${source}`;

export type PictureHost = {
  /** The same for a row and the one built in its place. */
  key: string;
  read?(path: string): Promise<Blob | null>;
  /** The paragraph's height as drawn, once every picture has settled and again whenever a new width changes it. */
  report(height: number): void;
  view?(picture: { path: string; name: string; url: string; thumb: HTMLImageElement }): void;
};

export function drawPictures(root: HTMLElement, host: PictureHost): () => void {
  const row = root.querySelector<HTMLElement>('.gg-md-pictures');
  if (!row) return () => {};
  const links = [...row.querySelectorAll<HTMLAnchorElement>('[data-gg-picture]')];
  const drawn: (Drawn | undefined)[] = links.map(() => undefined);
  let stopped = false;
  const report = () => host.report(Math.ceil(row.getBoundingClientRect().height));
  // Pictures wrap and scale with the column, so the height drawn at one width says nothing about another.
  const resized = new ResizeObserver(() => { if (row.clientWidth) report(); });
  const show = (at: number, picture: Drawn) => {
    const link = links[at]!;
    drawn[at] = picture;
    if (picture) {
      const { image, url } = picture;
      link.replaceChildren(image);
      link.setAttribute('data-drawn', '');
      link.addEventListener('click', (event) => {
        if (!host.view || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        event.stopPropagation();
        host.view({ path: link.dataset.ggPicture!, name: image.alt, url, thumb: image });
      });
    } else link.setAttribute('data-failed', '');
    if (drawn.includes(undefined)) return;
    row.setAttribute('data-settled', '');
    row.style.removeProperty('height');
    report();
    resized.observe(row);
  };
  const read = async (link: HTMLAnchorElement, at: number) => {
    const blob = await host.read?.(link.dataset.ggPicture!).catch(() => null);
    if (stopped) return;
    if (!blob) return show(at, null);
    const image = document.createElement('img');
    const url = URL.createObjectURL(blob);
    image.src = url;
    image.alt = link.textContent ?? '';
    image.draggable = false;
    const whole = await image.decode().then(() => true, () => false);
    if (stopped || !whole) URL.revokeObjectURL(url);
    if (!stopped) show(at, whole ? { image, url } : null);
  };
  const near = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    near.disconnect();
    links.forEach((link, at) => void read(link, at));
  }, { rootMargin: HTML_RENDER_NEAR_MARGIN });
  // The row it replaces may be taken down after this one is built, in the same task; both come before the next paint.
  queueMicrotask(() => {
    if (stopped) return;
    const kept = [...leaving].find((gone) => gone.key === host.key);
    if (!kept) return near.observe(row);
    leaving.delete(kept);
    kept.pictures.forEach((picture, at) => show(at, picture));
  });
  return () => {
    stopped = true;
    near.disconnect();
    resized.disconnect();
    if (drawn.includes(undefined)) return release(drawn);
    const gone = { key: host.key, pictures: drawn as Drawn[] };
    leaving.add(gone);
    setTimeout(() => {
      if (leaving.delete(gone)) release(gone.pictures);
    });
  };
}
