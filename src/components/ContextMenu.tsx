import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';

export interface ContextMenuItem {
  id: string;
  label?: string;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  divider?: boolean;
  onClick?: () => void;
  children?: ContextMenuItem[];
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxX = window.innerWidth - rect.width - 8;
    const maxY = window.innerHeight - rect.height - 8;
    setPos({
      left: Math.max(8, Math.min(x, maxX)),
      top: Math.max(8, Math.min(y, maxY)),
    });
  }, [x, y]);

  useEffect(() => {
    const handlePointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', handlePointer);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('keydown', handleKey);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      style={{ left: pos.left, top: pos.top }}
      className="fixed z-50 min-w-[196px] py-1 bg-[#FFFFFF] dark:bg-[#1F252E] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => {
        if (item.divider) {
          return (
            <div
              key={item.id}
              className="my-1 border-t border-[#E2E8F0] dark:border-[#2D3542]"
            />
          );
        }

        const hasChildren = Boolean(item.children && item.children.length > 0);
        const isSubOpen = openSubmenuId === item.id;

        return (
          <div
            key={item.id}
            className="relative"
            onMouseEnter={() => setOpenSubmenuId(hasChildren ? item.id : null)}
          >
            <button
              type="button"
              disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return;
                if (hasChildren) {
                  setOpenSubmenuId(isSubOpen ? null : item.id);
                  return;
                }
                item.onClick?.();
                onClose();
              }}
              className={`w-full px-3 py-1.5 text-xs flex items-center justify-between gap-4 text-left whitespace-nowrap ${
                item.disabled
                  ? 'text-[#94A3B8] dark:text-[#475569] cursor-not-allowed'
                  : item.danger
                    ? 'text-[#DC2626] hover:bg-[#FEE2E2] dark:hover:bg-[#450A0A] cursor-pointer'
                    : 'text-[#0F172A] dark:text-[#F3F4F6] hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white cursor-pointer'
              }`}
            >
              <span>{item.label}</span>
              <span className="flex items-center gap-1.5 text-[11px] font-mono-tabular opacity-70">
                {item.shortcut && <span>{item.shortcut}</span>}
                {hasChildren && <ChevronRight className="w-3.5 h-3.5" />}
              </span>
            </button>

            {hasChildren && isSubOpen && (
              <div className="absolute left-full top-0 ml-0.5 min-w-[156px] py-1 bg-[#FFFFFF] dark:bg-[#1F252E] border border-[#E2E8F0] dark:border-[#2D3542] rounded-md">
                {item.children!.map((sub) =>
                  sub.divider ? (
                    <div
                      key={sub.id}
                      className="my-1 border-t border-[#E2E8F0] dark:border-[#2D3542]"
                    />
                  ) : (
                    <button
                      key={sub.id}
                      type="button"
                      disabled={sub.disabled}
                      onClick={() => {
                        if (sub.disabled) return;
                        sub.onClick?.();
                        onClose();
                      }}
                      className={`w-full px-3 py-1.5 text-xs flex items-center justify-between gap-3 text-left whitespace-nowrap ${
                        sub.disabled
                          ? 'text-[#94A3B8] dark:text-[#475569] cursor-not-allowed'
                          : 'text-[#0F172A] dark:text-[#F3F4F6] hover:bg-[#EFF6FF] dark:hover:bg-[#2563EB] hover:text-[#2563EB] dark:hover:text-white cursor-pointer'
                      }`}
                    >
                      <span>{sub.label}</span>
                    </button>
                  )
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
