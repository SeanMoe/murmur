import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

export interface ContextMenuReactionOption {
  key: string;
  emoji: string;
  label: string;
  active?: boolean;
  onSelect: () => void;
}

export type ContextMenuEntry =
  | {
      type?: 'item';
      label: string;
      icon?: ReactNode;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    }
  | {
      type: 'separator';
    }
  | {
      type: 'reactions';
      options: ContextMenuReactionOption[];
    };

interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuEntry[];
}

interface ContextMenuContextValue {
  openMenu: (e: ReactMouseEvent, items: ContextMenuEntry[]) => void;
  closeMenu: () => void;
}

const ContextMenuContext = createContext<ContextMenuContextValue | null>(null);

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) {
    return true;
  }
  return Boolean(el.closest('input, textarea, [contenteditable="true"]'));
}

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const menuRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => {
    setMenu(null);
  }, []);

  const openMenu = useCallback((e: ReactMouseEvent, items: ContextMenuEntry[]) => {
    if (items.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    setCoords({ left: e.clientX, top: e.clientY });
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);

  // Suppress default browser/WebView2 right-click menu outside editable text inputs
  useEffect(() => {
    const handleGlobalContextMenu = (e: MouseEvent) => {
      if (isEditableTarget(e.target)) {
        setMenu(null);
        return;
      }
      e.preventDefault();
      setMenu(null);
    };

    window.addEventListener('contextmenu', handleGlobalContextMenu);
    return () => window.removeEventListener('contextmenu', handleGlobalContextMenu);
  }, []);

  // Dismiss on Escape, outside pointer click, scroll, resize, or blur
  useEffect(() => {
    if (!menu) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenu(null);
      }
    };
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    const handleDismiss = () => setMenu(null);

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('mousedown', handlePointerDown, true);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('blur', handleDismiss);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('mousedown', handlePointerDown, true);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [menu]);

  // Clamp position inside viewport so the menu never clips off-screen
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
    setCoords({
      left: Math.min(Math.max(pad, menu.x), maxLeft),
      top: Math.min(Math.max(pad, menu.y), maxTop),
    });
  }, [menu]);

  return (
    <ContextMenuContext.Provider value={{ openMenu, closeMenu }}>
      {children}
      {menu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ left: coords.left, top: coords.top }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            className="fixed z-[100] min-w-[196px] max-w-[260px] rounded-xl border border-[rgba(255,248,240,0.12)] bg-[#1E1C1A] p-1.5 text-[#EAE6E1] shadow-2xl shadow-black/60 select-none"
          >
            {menu.items.map((entry, idx) => {
              if (entry.type === 'separator') {
                return (
                  <div
                    key={`sep-${idx}`}
                    role="separator"
                    className="my-1 h-px bg-[rgba(255,248,240,0.08)]"
                  />
                );
              }
              if (entry.type === 'reactions') {
                return (
                  <div
                    key={`react-${idx}`}
                    className="flex items-center justify-between gap-0.5 px-1 py-0.5"
                  >
                    {entry.options.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          closeMenu();
                          opt.onSelect();
                        }}
                        title={opt.label}
                        aria-label={opt.label}
                        className={`flex h-7 w-7 items-center justify-center rounded-md text-sm transition-transform hover:scale-110 hover:bg-[#2D2A27] ${
                          opt.active ? 'bg-[#7B8FA1]/20' : ''
                        }`}
                      >
                        {opt.emoji}
                      </button>
                    ))}
                  </div>
                );
              }
              return (
                <button
                  key={`${entry.label}-${idx}`}
                  type="button"
                  role="menuitem"
                  disabled={entry.disabled}
                  onClick={() => {
                    if (entry.disabled) return;
                    closeMenu();
                    entry.onSelect();
                  }}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    entry.danger
                      ? 'text-[#C96D61] hover:bg-[#C96D61]/15'
                      : 'text-[#EAE6E1] hover:bg-[#262422]'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {entry.icon && (
                      <span
                        className={`shrink-0 ${entry.danger ? 'text-[#C96D61]' : 'text-[#9E9890]'}`}
                        aria-hidden="true"
                      >
                        {entry.icon}
                      </span>
                    )}
                    <span className="truncate">{entry.label}</span>
                  </span>
                  {entry.shortcut && (
                    <span className="shrink-0 font-mono text-[10px] text-[#76716A]">
                      {entry.shortcut}
                    </span>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </ContextMenuContext.Provider>
  );
}

export function useContextMenu(): ContextMenuContextValue {
  const ctx = useContext(ContextMenuContext);
  if (!ctx) {
    throw new Error('useContextMenu must be used inside ContextMenuProvider');
  }
  return ctx;
}
