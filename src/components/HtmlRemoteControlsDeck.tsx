import { FormEvent, useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import {
  AppMode,
  HtmlRemoteControlButton,
  HtmlRemoteControlsGroup,
} from '../types/program';
import { triggerHtmlRemoteControl } from '../services/htmlBridgeHost';

interface HtmlRemoteControlsDeckProps {
  groups: HtmlRemoteControlsGroup[];
  issuedBy: AppMode;
  variant?: 'card' | 'section';
}

function roundNumeric(val: number): number {
  return Math.round(val * 1000) / 1000;
}

function resolveButtonClass(btn: HtmlRemoteControlButton): string {
  if (btn.variant === 'danger') {
    return `bg-[#DC2626] hover:bg-[#B91C1C] border-[#DC2626] text-white${btn.active ? ' ring-2 ring-[#DC2626]/35' : ''}`;
  }
  if (btn.variant === 'success') {
    return `bg-[#16A34A] hover:bg-[#15803D] border-[#16A34A] text-white${btn.active ? ' ring-2 ring-[#16A34A]/35' : ''}`;
  }
  if (btn.variant === 'primary' || btn.active) {
    return 'bg-[#2563EB] hover:bg-[#1D4ED8] border-[#2563EB] text-white';
  }
  return 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] hover:border-[#2563EB]';
}

const DEFAULT_COLOR_PRESETS = [
  '#2563EB',
  '#DC2626',
  '#16A34A',
  '#D97706',
  '#FFFFFF',
  '#000000',
];

export function HtmlRemoteControlsDeck({
  groups,
  issuedBy,
  variant = 'card',
}: HtmlRemoteControlsDeckProps) {
  const [draftNumbers, setDraftNumbers] = useState<Record<string, number>>({});
  const [draftTexts, setDraftTexts] = useState<Record<string, string>>({});
  const [draftColors, setDraftColors] = useState<Record<string, string>>({});
  const lastEmitTsRef = useRef<Record<string, number>>({});

  useEffect(() => {
    setDraftTexts((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const g of groups) {
        for (const c of g.controls) {
          if (c.type === 'text') {
            const key = `${g.scopeKey}:${c.id}`;
            if (next[key] === undefined && typeof c.value === 'string') {
              next[key] = c.value;
              changed = true;
            }
          }
        }
      }
      return changed ? next : prev;
    });
  }, [groups]);

  if (groups.length === 0) return null;

  const emitNumeric = (
    group: HtmlRemoteControlsGroup,
    ctrl: HtmlRemoteControlButton,
    rawVal: number,
    immediate: boolean
  ) => {
    const min = typeof ctrl.min === 'number' ? ctrl.min : 0;
    const max = typeof ctrl.max === 'number' ? ctrl.max : 100;
    const clamped = roundNumeric(Math.max(min, Math.min(max, rawVal)));
    const key = `${group.scopeKey}:${ctrl.id}`;

    if (immediate) {
      setDraftNumbers((prev) => {
        if (prev[key] === undefined) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    } else {
      setDraftNumbers((prev) => ({ ...prev, [key]: clamped }));
    }

    const now = performance.now();
    const lastTs = lastEmitTsRef.current[key] || 0;
    if (immediate || now - lastTs >= 65) {
      lastEmitTsRef.current[key] = now;
      triggerHtmlRemoteControl({
        controlId: ctrl.id,
        type: ctrl.type || 'slider',
        label: ctrl.label,
        value: clamped,
        scopeKey: group.scopeKey,
        cueId: group.cueId,
        layerId: group.layerId,
        issuedBy,
        syncValue: true,
      });
    }
  };

  const emitColor = (
    group: HtmlRemoteControlsGroup,
    ctrl: HtmlRemoteControlButton,
    colorHex: string,
    immediate: boolean
  ) => {
    const normalized = colorHex.trim().toUpperCase();
    const key = `${group.scopeKey}:${ctrl.id}`;
    if (immediate) {
      setDraftColors((prev) => {
        if (prev[key] === undefined) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
    } else {
      setDraftColors((prev) => ({ ...prev, [key]: normalized }));
    }

    const now = performance.now();
    const lastTs = lastEmitTsRef.current[key] || 0;
    if (immediate || now - lastTs >= 70) {
      lastEmitTsRef.current[key] = now;
      triggerHtmlRemoteControl({
        controlId: ctrl.id,
        type: 'color',
        label: ctrl.label,
        value: normalized,
        scopeKey: group.scopeKey,
        cueId: group.cueId,
        layerId: group.layerId,
        issuedBy,
        syncValue: true,
      });
    }
  };

  const renderGroupControls = (group: HtmlRemoteControlsGroup) => {
    type Segment =
      | { kind: 'buttons'; items: HtmlRemoteControlButton[] }
      | { kind: 'single'; item: HtmlRemoteControlButton };

    const segments: Segment[] = [];
    for (const ctrl of group.controls) {
      const cType = ctrl.type || 'button';
      if (cType === 'button') {
        const last = segments[segments.length - 1];
        if (last && last.kind === 'buttons') {
          last.items.push(ctrl);
        } else {
          segments.push({ kind: 'buttons', items: [ctrl] });
        }
      } else {
        segments.push({ kind: 'single', item: ctrl });
      }
    }

    return segments.map((seg, segIdx) => {
      if (seg.kind === 'buttons') {
        return (
          <div key={`btns_${segIdx}`} className="flex flex-wrap gap-2">
            {seg.items.map((btn) => (
              <button
                key={btn.id}
                type="button"
                disabled={Boolean(btn.disabled)}
                onClick={() =>
                  triggerHtmlRemoteControl({
                    controlId: btn.id,
                    type: 'button',
                    label: btn.label,
                    value: true,
                    scopeKey: group.scopeKey,
                    cueId: group.cueId,
                    layerId: group.layerId,
                    issuedBy,
                  })
                }
                className={`min-h-[44px] px-3.5 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 active:scale-[0.98] disabled:opacity-40 cursor-pointer ${resolveButtonClass(btn)}`}
              >
                {btn.label}
              </button>
            ))}
          </div>
        );
      }

      const ctrl = seg.item;
      const key = `${group.scopeKey}:${ctrl.id}`;
      const cType = ctrl.type || 'button';

      if (cType === 'toggle') {
        const checked = Boolean(ctrl.value !== undefined ? ctrl.value : ctrl.active);
        return (
          <button
            key={ctrl.id}
            type="button"
            disabled={Boolean(ctrl.disabled)}
            onClick={() =>
              triggerHtmlRemoteControl({
                controlId: ctrl.id,
                type: 'toggle',
                label: ctrl.label,
                value: !checked,
                scopeKey: group.scopeKey,
                cueId: group.cueId,
                layerId: group.layerId,
                issuedBy,
                syncValue: true,
              })
            }
            className="w-full min-h-[44px] px-3 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-between gap-3 disabled:opacity-40 cursor-pointer"
          >
            <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
              {ctrl.label}
            </span>
            <span
              className={`w-10 h-6 rounded-full p-0.5 transition-colors flex items-center shrink-0 ${
                checked ? 'bg-[#2563EB] justify-end' : 'bg-[#CBD5E1] dark:bg-[#475569] justify-start'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
            </span>
          </button>
        );
      }

      if (cType === 'slider') {
        const min = typeof ctrl.min === 'number' ? ctrl.min : 0;
        const max = typeof ctrl.max === 'number' ? ctrl.max : 100;
        const step = typeof ctrl.step === 'number' && ctrl.step > 0 ? ctrl.step : 1;
        const baseVal = typeof ctrl.value === 'number' ? ctrl.value : min;
        const currentVal = draftNumbers[key] !== undefined ? draftNumbers[key] : baseVal;
        return (
          <div key={ctrl.id} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {ctrl.label}
              </span>
              <span className="font-mono-tabular font-semibold text-[#0F172A] dark:text-[#F3F4F6] whitespace-nowrap shrink-0">
                {currentVal}
                {ctrl.unit || ''}
              </span>
            </div>
            <input
              type="range"
              min={min}
              max={max}
              step={step}
              disabled={Boolean(ctrl.disabled)}
              value={currentVal}
              onChange={(e) => emitNumeric(group, ctrl, Number(e.target.value), false)}
              onMouseUp={(e) =>
                emitNumeric(group, ctrl, Number((e.target as HTMLInputElement).value), true)
              }
              onTouchEnd={(e) =>
                emitNumeric(group, ctrl, Number((e.target as HTMLInputElement).value), true)
              }
              className="w-full h-10 accent-[#2563EB] cursor-pointer disabled:opacity-40"
            />
          </div>
        );
      }

      if (cType === 'stepper') {
        const min = typeof ctrl.min === 'number' ? ctrl.min : 0;
        const max = typeof ctrl.max === 'number' ? ctrl.max : 100;
        const step = typeof ctrl.step === 'number' && ctrl.step > 0 ? ctrl.step : 1;
        const currentVal = roundNumeric(typeof ctrl.value === 'number' ? ctrl.value : min);
        return (
          <div
            key={ctrl.id}
            className="min-h-[44px] flex items-center justify-between gap-3"
          >
            <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
              {ctrl.label}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-label={`${ctrl.label} 减少`}
                disabled={Boolean(ctrl.disabled) || currentVal <= min}
                onClick={() => emitNumeric(group, ctrl, currentVal - step, true)}
                className="w-11 h-11 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center active:scale-95 disabled:opacity-40 cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
              <span className="min-w-[3.25rem] px-1 text-center text-xs font-mono-tabular font-semibold whitespace-nowrap">
                {currentVal}
                {ctrl.unit || ''}
              </span>
              <button
                type="button"
                aria-label={`${ctrl.label} 增加`}
                disabled={Boolean(ctrl.disabled) || currentVal >= max}
                onClick={() => emitNumeric(group, ctrl, currentVal + step, true)}
                className="w-11 h-11 rounded-lg border border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] flex items-center justify-center active:scale-95 disabled:opacity-40 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      }

      if (cType === 'select' && Array.isArray(ctrl.options)) {
        const currentVal = typeof ctrl.value === 'string' ? ctrl.value : ctrl.options[0]?.value;
        return (
          <div key={ctrl.id} className="space-y-1.5">
            {ctrl.label && (
              <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {ctrl.label}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {ctrl.options.map((opt) => {
                const selected = opt.value === currentVal;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={Boolean(ctrl.disabled)}
                    onClick={() =>
                      triggerHtmlRemoteControl({
                        controlId: ctrl.id,
                        type: 'select',
                        label: ctrl.label || opt.label,
                        value: opt.value,
                        scopeKey: group.scopeKey,
                        cueId: group.cueId,
                        layerId: group.layerId,
                        issuedBy,
                        syncValue: true,
                      })
                    }
                    className={`min-h-[40px] px-3 rounded-lg border text-xs font-medium whitespace-nowrap shrink-0 active:scale-[0.98] disabled:opacity-40 cursor-pointer ${
                      selected
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'border-[#E2E8F0] dark:border-[#2D3542] bg-[#F8FAFC] dark:bg-[#222832] text-[#0F172A] dark:text-[#F3F4F6] hover:border-[#2563EB]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      }

      if (cType === 'text') {
        const textVal =
          draftTexts[key] !== undefined
            ? draftTexts[key]
            : typeof ctrl.value === 'string'
              ? ctrl.value
              : '';
        const handleSubmit = (e: FormEvent) => {
          e.preventDefault();
          if (ctrl.disabled) return;
          triggerHtmlRemoteControl({
            controlId: ctrl.id,
            type: 'text',
            label: ctrl.label,
            value: textVal,
            scopeKey: group.scopeKey,
            cueId: group.cueId,
            layerId: group.layerId,
            issuedBy,
            syncValue: true,
          });
        };
        return (
          <form key={ctrl.id} onSubmit={handleSubmit} className="space-y-1.5">
            {ctrl.label && (
              <div className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
                {ctrl.label}
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={textVal}
                maxLength={ctrl.maxLength || 200}
                disabled={Boolean(ctrl.disabled)}
                placeholder={ctrl.placeholder || '输入内容'}
                onChange={(e) => setDraftTexts((prev) => ({ ...prev, [key]: e.target.value }))}
                className="flex-1 min-w-0 h-11 px-3 rounded-lg bg-[#F8FAFC] dark:bg-[#111418] border border-[#E2E8F0] dark:border-[#2D3542] text-xs text-[#0F172A] dark:text-[#F3F4F6] focus:outline-none focus:border-[#2563EB] disabled:opacity-40"
              />
              <button
                type="submit"
                disabled={Boolean(ctrl.disabled)}
                className="min-h-[44px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-medium whitespace-nowrap shrink-0 active:scale-[0.98] disabled:opacity-40 cursor-pointer"
              >
                {ctrl.submitLabel || '发送'}
              </button>
            </div>
          </form>
        );
      }

      if (cType === 'color') {
        const baseColor = typeof ctrl.value === 'string' ? ctrl.value : '#2563EB';
        const activeColor = draftColors[key] || baseColor;
        const presets =
          Array.isArray(ctrl.presets) && ctrl.presets.length > 0
            ? ctrl.presets
            : DEFAULT_COLOR_PRESETS;
        return (
          <div key={ctrl.id} className="min-h-[44px] flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#0F172A] dark:text-[#F3F4F6] truncate">
              {ctrl.label}
            </span>
            <div className="flex items-center gap-1.5 flex-wrap justify-end shrink-0">
              {presets.map((hex) => {
                const selected = activeColor.toUpperCase() === hex.toUpperCase();
                return (
                  <button
                    key={hex}
                    type="button"
                    aria-label={hex}
                    disabled={Boolean(ctrl.disabled)}
                    onClick={() => emitColor(group, ctrl, hex, true)}
                    className={`w-8 h-8 rounded-md border cursor-pointer disabled:opacity-40 ${
                      selected
                        ? 'border-[#2563EB] ring-2 ring-[#2563EB]'
                        : 'border-[#CBD5E1] dark:border-[#475569]'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                );
              })}
              <input
                type="color"
                aria-label={ctrl.label}
                disabled={Boolean(ctrl.disabled)}
                value={/^#[0-9a-fA-F]{6}$/.test(activeColor) ? activeColor : '#2563EB'}
                onChange={(e) => emitColor(group, ctrl, e.target.value, false)}
                onBlur={(e) => emitColor(group, ctrl, e.target.value, true)}
                className="w-9 h-8 p-0.5 rounded-md border border-[#E2E8F0] dark:border-[#2D3542] bg-transparent cursor-pointer shrink-0 disabled:opacity-40"
              />
            </div>
          </div>
        );
      }

      return null;
    });
  };

  return (
    <>
      {groups.map((group) =>
        variant === 'card' ? (
          <section
            key={group.scopeKey}
            className="rounded-xl bg-[#FFFFFF] dark:bg-[#181C22] border border-[#E2E8F0] dark:border-[#2D3542] p-3.5 space-y-3"
          >
            <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
              {group.title || '网页控制'}
            </div>
            <div className="space-y-3">{renderGroupControls(group)}</div>
          </section>
        ) : (
          <div
            key={group.scopeKey}
            className="pt-3 border-t border-[#E2E8F0] dark:border-[#2D3542] space-y-3"
          >
            <div className="text-xs font-semibold text-[#0F172A] dark:text-[#F3F4F6] truncate">
              {group.title || '网页控制'}
            </div>
            <div className="space-y-3">{renderGroupControls(group)}</div>
          </div>
        )
      )}
    </>
  );
}
