import type { ReactNode } from 'react';
import { isTauriDesktop, openExternalUrl } from './tauri';

export interface TextSegment {
  type: 'text' | 'link';
  value: string;
  href?: string;
}

// Matches http(s)://... or www.... URLs preceded by start-of-string or non-word/non-slash chars
const URL_REGEX = /(?:https?:\/\/|www\.)[^\s<>"{}|\\^`[\]]+/gi;
const TRAILING_PUNCT_REGEX = /[.,!?;:'"]+$/;

function trimTrailingPunctuation(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = '';

  while (url.length > 0) {
    const punctMatch = url.match(TRAILING_PUNCT_REGEX);
    if (punctMatch) {
      const cut = punctMatch[0];
      url = url.slice(0, -cut.length);
      trailing = cut + trailing;
      continue;
    }

    // Strip unmatched closing parenthesis/bracket at the end while keeping balanced pairs
    // e.g. "(https://example.com)" -> strips ")", while Wikipedia "..._(programming_language)" keeps ")"
    const lastChar = url[url.length - 1];
    if (lastChar === ')') {
      const opens = (url.match(/\(/g) || []).length;
      const closes = (url.match(/\)/g) || []).length;
      if (closes > opens) {
        url = url.slice(0, -1);
        trailing = ')' + trailing;
        continue;
      }
    }
    break;
  }

  return { url, trailing };
}

function toSafeHref(displayUrl: string): string | null {
  const candidate = /^https?:\/\//i.test(displayUrl) ? displayUrl : `https://${displayUrl}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || !parsed.hostname.includes('.')) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function splitTextWithLinks(text: string): TextSegment[] {
  if (!text) return [];
  const segments: TextSegment[] = [];
  URL_REGEX.lastIndex = 0;

  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_REGEX.exec(text)) !== null) {
    const start = match.index;
    const rawMatch = match[0];

    // Skip matches directly preceded by an alphanumeric character (e.g. "foowww.bar.com")
    if (start > 0 && /[a-zA-Z0-9@]/.test(text[start - 1])) {
      continue;
    }

    const { url, trailing } = trimTrailingPunctuation(rawMatch);
    const href = toSafeHref(url);
    if (!href) continue;

    if (start > cursor) {
      segments.push({ type: 'text', value: text.slice(cursor, start) });
    }
    segments.push({ type: 'link', value: url, href });
    cursor = start + rawMatch.length - trailing.length;
  }

  if (cursor < text.length) {
    segments.push({ type: 'text', value: text.slice(cursor) });
  }

  return segments;
}

export function renderLinkedText(text: string, linkClassName?: string): ReactNode {
  const segments = splitTextWithLinks(text);
  if (segments.length === 0) return text;
  if (segments.length === 1 && segments[0].type === 'text') return text;

  const desktop = isTauriDesktop();

  return segments.map((seg, idx) => {
    if (seg.type !== 'link' || !seg.href) {
      return <span key={idx}>{seg.value}</span>;
    }
    const href = seg.href;
    return (
      <a
        key={idx}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-chat-link={href}
        onClick={(e) => {
          e.stopPropagation();
          if (desktop) {
            e.preventDefault();
            void openExternalUrl(href);
          }
        }}
        className={
          linkClassName ||
          'text-[#7B8FA1] underline decoration-[#7B8FA1]/50 underline-offset-2 transition-colors hover:text-[#EAE6E1] hover:decoration-[#EAE6E1]'
        }
        title={`Open ${href}`}
      >
        {seg.value}
      </a>
    );
  });
}
