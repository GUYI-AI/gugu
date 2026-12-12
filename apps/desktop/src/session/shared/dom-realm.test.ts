// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { isDom } from './dom-realm';

afterEach(() => { document.body.replaceChildren(); });

it('judges a node of another window by that window\'s classes', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const other = frame.contentDocument!;
  const input = other.createElement('input');
  const root = other.createElement('div').attachShadow({ mode: 'open' });

  expect(input instanceof HTMLElement).toBe(false);
  expect(isDom(input, 'HTMLElement')).toBe(true);
  expect(isDom(input, 'HTMLInputElement')).toBe(true);
  expect(isDom(input, 'HTMLTextAreaElement')).toBe(false);
  expect(isDom(other.createTextNode('x'), 'Node')).toBe(true);
  expect(isDom(other.createTextNode('x'), 'Element')).toBe(false);
  expect(isDom(root, 'ShadowRoot')).toBe(true);
});

it('judges a node moved into another window, which keeps the classes it was made with', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const editor = frame.contentDocument!.adoptNode(document.createElement('div'));
  frame.contentDocument!.body.append(editor);

  expect(editor instanceof (frame.contentWindow as typeof window).HTMLElement).toBe(false);
  expect(isDom(editor, 'HTMLElement')).toBe(true);
});

it('tells element kinds apart', () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  expect(isDom(svg, 'Element')).toBe(true);
  expect(isDom(svg, 'HTMLElement')).toBe(false);
  expect(isDom(document.createElement('textarea'), 'HTMLTextAreaElement')).toBe(true);
  expect(isDom(document.createElement('iframe'), 'HTMLIFrameElement')).toBe(true);
  expect(isDom(document.createElement('div'), 'HTMLIFrameElement')).toBe(false);
  expect(isDom(document.createDocumentFragment(), 'ShadowRoot')).toBe(false);
});

it('is false for what is not a node', () => {
  expect(isDom(null, 'Node')).toBe(false);
  expect(isDom(window, 'Node')).toBe(false);
  expect(isDom({ ownerDocument: document }, 'Element')).toBe(false);
});

it('judges a node of a document without a window here', () => {
  const parsed = new DOMParser().parseFromString('<p>x</p>', 'text/html');
  expect(isDom(parsed.querySelector('p'), 'HTMLElement')).toBe(true);
});
