import { useEffect, useRef } from 'react';
import type { BrowserWebviewElement } from '@renderer/features/browser/browser-webview-types';
import { openAppPage } from './app-page-element';

/**
 * One App page where a `<webview>` would be. `onPage` is its ref: the element that answers as that webview did, and null
 * as it goes. A new `partition` or `src` is another page: give it another key.
 */
export function AppPageView({ partition, src, className, onPage }: {
  partition: string;
  src: string;
  className: string;
  onPage: (element: BrowserWebviewElement | null) => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<BrowserWebviewElement | null>(null);
  const firstRef = useRef({ partition, src });

  // Declared first: the page is there when the second effect hands it over.
  useEffect(() => {
    const page = openAppPage(boxRef.current!, { partition: firstRef.current.partition, url: firstRef.current.src });
    pageRef.current = page.element;
    return () => { pageRef.current = null; page.close(); };
  }, []);
  useEffect(() => {
    onPage(pageRef.current);
    return () => onPage(null);
  }, [onPage]);

  return <div ref={boxRef} className={`bg-[length:100%_100%] bg-no-repeat outline-none ${className}`} />;
}
